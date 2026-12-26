/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IReaderSelectionContext } from './readerDocumentView.js';
import { IReaderNoteEntry, readNoteChildren, readNoteBodyText } from '../common/readerNotes.js';

// The note reading logic (real ticket fields, any workspace code) lives in common/readerNotes.ts so the
// Node unit tests can drive it without a DOM. It is re-exported here because the widget, the menu and
// the browser tests use these names from this file. Interfaces are re-exported with `export type` so a
// transpile-only build (esbuild) does not emit them as runtime values.
export {
	InMemoryNoteFileService,
	TICKET_FILE_CANDIDATES,
	firstExcerptLine,
	firstNonEmptyLine,
	headingTitleOf,
	pageMentionIn,
	parseNoteMeta,
	parseTicketMetaFields,
	readFirstTicketFile,
	readNoteBodyText,
	readNoteChildren,
	readNoteMeta,
	readNoteTitle,
	sourceNameIn,
	stripTicketFrontMatter
} from '../common/readerNotes.js';
export type { IReaderNoteEntry, IParsedNoteMeta, IReaderNoteFileService } from '../common/readerNotes.js';

/**
 * UI-178 Reader: the right column's upper half — the reading notes of this ticket. A note is a
 * Note child ticket of the current ticket (stored in its own ticket folder, saved with the ticket).
 * The list shows title + excerpt; a click shows the full text of the note (read from its real
 * ticket files) and can jump the document back to the source page. A selection in the note detail
 * keeps the Reader right-click menu (B8).
 *
 * A child folder is a note when its real ticket file carries `- **Ticket Type**: note` — read with
 * the project's own ticket readers (`readTopLevelMetadata`, `readTicketReadmeDescription`,
 * `readTicketFileResolvedIfExists`, see common/readerNotes.ts). The workspace ticket code is never
 * assumed (A2: any workspace works, `ABC-0007` as well as `DEMOW-0063`); the title comes from the
 * real `- **Title**: ...` field of the README and the body from the real `- **Description**: ...`
 * field (its `<br>` tokens decoded, `@file(.agents/fields/...)` references resolved). The list never
 * looks for a `note.md` file.
 */

export interface IReaderNotesViewOptions {
	readonly ticketFolder: URI;
	readonly fileService: IFileService;
	/** A note was opened: jump the document to its page when it has one. */
	readonly onSelect?: (note: IReaderNoteEntry, page?: number) => void;
	/** "Open note": the widget opens the note's own ticket page in the editor (DEMOW-0128 item 3). */
	readonly onOpenNote?: (note: IReaderNoteEntry) => void;
	/** A right-click in the note detail with the selection context (B8: the same Reader menu). */
	readonly onContextMenu?: (context: IReaderSelectionContext, x: number, y: number) => void;
}

/** The workbench theme colours the notes view controls use (B9: readable in dark AND light). */
const NOTES_THEME = {
	buttonSecondaryBackground: 'var(--vscode-button-secondaryBackground)',
	buttonSecondaryForeground: 'var(--vscode-button-secondaryForeground)',
	panelBorder: 'var(--vscode-panel-border)',
	editorForeground: 'var(--vscode-editor-foreground)',
	descriptionForeground: 'var(--vscode-descriptionForeground)'
};

export class ReaderNotesView extends Disposable {



	private readonly element: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly detailHost: HTMLElement;
	private readonly options: IReaderNotesViewOptions;
	private readonly refreshBtn: HTMLButtonElement;
	private notes: IReaderNoteEntry[] = [];
	/** The listeners of the rows drawn by the LAST refresh (B10). Every refresh clears it first and
	 *  puts its own listeners in it, so the list of a ticket with 30 notes does not keep 30 old row
	 *  listeners alive. The refresh button's own listener is registered once in the constructor and is
	 *  not in here. */
	private readonly listDisposables = new DisposableStore();
	/** The listeners of the buttons of the detail shown now (T8: kept apart from the row listeners, so
	 *  showing a note does not clear the rows' CLICK listeners; clicking a second row still opens it). */
	private readonly detailDisposables = new DisposableStore();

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
		// B9: theme colours so the refresh button (codicon glyph) is visible in dark AND light; a
		// browser default button was white with a light glyph in the dark theme
		this.refreshBtn.style.marginLeft = 'auto';
		this.refreshBtn.style.background = NOTES_THEME.buttonSecondaryBackground;
		this.refreshBtn.style.color = NOTES_THEME.buttonSecondaryForeground;
		const refreshIcon = append(this.refreshBtn, $('span'));
		refreshIcon.className = ThemeIcon.asClassName(Codicon.sync);
		this._register(addDisposableListener(this.refreshBtn, EventType.CLICK, () => { void this.refresh(); }));
		// B10: the listeners of the rows and of the detail buttons live in their own stores; a new refresh or a
		// new detail clears the matching one first, so opening notes again does not stack listeners (B10) and
		// showing a note keeps the rows clickable (T8).
		this._register(this.listDisposables);
		this._register(this.detailDisposables);

		this.listHost = append(this.element, $('div.reader-notes-list'));
		this.listHost.style.overflow = 'auto';
		this.listHost.style.flex = '1';
		this.listHost.style.minHeight = '0';

		this.detailHost = append(this.element, $('div.reader-notes-detail'));
		this.detailHost.style.borderTop = `1px solid ${NOTES_THEME.panelBorder}`;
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
		// B10: the rows drawn before are gone, so their listeners go too (no pile-up on every refresh)
		this.listDisposables.clear();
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
			// DEMOW-0128 item 1: the row shows where the quote came from (the note's own source), not only its title
			if (note.source) {
				const from = append(titleRow, $('div.reader-note-row-source', undefined, `From ${note.source}`));
				from.style.fontSize = '10px';
				from.style.opacity = '0.7';
				from.style.whiteSpace = 'nowrap';
				from.style.overflow = 'hidden';
				from.style.textOverflow = 'ellipsis';
			}
			if (note.excerpt) {
				const excerpt = append(row, $('div.reader-note-row-excerpt', undefined, note.excerpt));
				excerpt.style.fontSize = '11px';
				excerpt.style.opacity = '0.75';
				excerpt.style.whiteSpace = 'nowrap';
				excerpt.style.overflow = 'hidden';
				excerpt.style.textOverflow = 'ellipsis';
			}
			// DEMOW-0128 item 3: a click opens the note (its ticket page in the editor) and shows its text below
			this.listDisposables.add(addDisposableListener(row, EventType.CLICK, () => { void this.showNote(note); }));
		}
	}

	private async showNote(note: IReaderNoteEntry): Promise<void> {
		// T8: only the detail's own buttons are replaced (their listeners go with them); the rows keep
		// their CLICK listeners, so clicking another row still shows that note (B10, no pile-up)
		this.detailDisposables.clear();
		this.detailHost.style.display = 'block';
		clearNode(this.detailHost);
		const titleEl = document.createElement('div');
		titleEl.className = 'reader-note-detail-title';
		titleEl.textContent = note.title;
		titleEl.style.fontWeight = '700';
		this.detailHost.appendChild(titleEl);
		const body = document.createElement('div');
		body.className = 'reader-note-detail-body reader-doc-markdown';
		body.textContent = 'Loading...';
		this.detailHost.appendChild(body);
		if (note.page) {
			const jump = document.createElement('button');
			jump.type = 'button';
			jump.className = 'reader-note-goto';
			jump.textContent = `Go to page ${note.page}`;
			this.detailHost.appendChild(jump);
			this.detailDisposables.add(addDisposableListener(jump, EventType.CLICK, () => this.options.onSelect?.(note, note.page)));
		}
		// DEMOW-0128 item 3: "Open" the note itself (its ticket page), so a click does more than select a row
		const open = document.createElement('button');
		open.type = 'button';
		open.className = 'reader-note-open';
		open.textContent = 'Open note';
		this.detailHost.appendChild(open);
		this.detailDisposables.add(addDisposableListener(open, EventType.CLICK, () => this.options.onOpenNote?.(note)));
		try {
			const text = await readNoteBodyText(note, this.options.fileService);
			// DEMOW-0128 item 1: the note text is a note description written in Markdown (quote lines, headings),
			// so it is rendered like the document view instead of shown as raw source
			const rendered = renderMarkdown(new MarkdownString(text || note.excerpt || '(empty note)'));
			clearNode(body);
			body.appendChild(rendered.element);
		} catch {
			body.textContent = note.excerpt || '(note text could not be read)';
		}
		this.options.onSelect?.(note, note.page);
	}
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
