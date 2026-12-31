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
	/**
	 * DEMOW-0149: the height (in pixels) the note detail shows when a note is open. The card sets it from its own
	 * box (see `ReaderNotesView.setDetailHeight`), so the detail is measured against the room the card really has
	 * instead of a share of a box that is sized by its content. Undefined: the detail keeps the share of its own
	 * box (the CSS `max-height`), which is what a notes view outside the card gets.
	 */
	readonly detailHeight?: number;
	/** A note was opened: jump the document to its page when it has one. */
	readonly onSelect?: (note: IReaderNoteEntry, page?: number) => void;
	/** "Open note": the widget opens the note's own ticket page in the editor (DEMOW-0128 item 3). */
	readonly onOpenNote?: (note: IReaderNoteEntry) => void;
	/** A right-click in the note detail with the selection context (B8: the same Reader menu). */
	readonly onContextMenu?: (context: IReaderSelectionContext, x: number, y: number) => void;
}

/**
 * DEMOW-0149: the share of the notes box the note detail keeps when the card gives it no height (a notes view
 * outside the card): the detail is laid over the box and fills it, so its height is the box's height.
 */
const NOTE_DETAIL_MAX_SHARE = '100%';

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
	/** DEMOW-0149: the flex column that holds the list and the note detail (title, body, buttons). */
	private readonly bodyHost: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly detailHost: HTMLElement;
	private readonly options: IReaderNotesViewOptions;
	private readonly refreshBtn: HTMLButtonElement;
	private notes: IReaderNoteEntry[] = [];
	/** DEMOW-0149: the detail height the card set with `setDetailHeight` (undefined: the CSS share of the box). */
	private detailHeightPx: number | undefined;
	/** DEMOW-0149: true once dispose() ran (a refresh that is still reading then draws nothing). */
	private disposed = false;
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
		// DEMOW-0149: the notes view fills the box it is put in (a flex child of a column takes `flex: 1 1 auto` with
		// `min-height: 0`), so the list and the note detail inside it are laid out against the room the box really has;
		// the box itself takes the room of the column (`flex: 1 1 auto`, `min-height: 0`) and does not grow past it.
		this.element.style.flex = '1 1 auto';
		// fixed height: the list scrolls inside it instead of stretching the card (A5)
		this.element.style.height = '100%';
		this.element.style.minHeight = '0';
		this.element.style.minWidth = '0';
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
		// DEMOW-0149: a refresh whose read takes longer than the life of this view (the card was closed while it
		// read the folders) must not put listeners into a store that is disposed already: the view is then gone and
		// nothing is drawn. The flag is set in dispose() and checked in refresh() after its read.
		this.disposed = false;

		// DEMOW-0149: the body is a flex column inside the notes box, so its three parts are laid out by the browser:
		// the title keeps its own height, the buttons keep their own height and the LIST takes the room between them.
		// A list of 30 notes scrolls inside that room instead of stretching the card (A5 stays), and a note that is
		// open shows its body in the room the card really has - at least NOTE_DETAIL_MIN_LINES lines (item 1) - with
		// its buttons visible without scrolling (item 2). The classes carry the look (media/reader.css); nothing here
		// hard-codes a colour.
		this.bodyHost = append(this.element, $('div.reader-notes-body'));
		this.bodyHost.style.display = 'flex';
		this.bodyHost.style.flexDirection = 'column';
		this.bodyHost.style.flex = '1 1 auto';
		this.bodyHost.style.minHeight = '0';
		this.bodyHost.style.gap = '6px';
		this.bodyHost.style.boxSizing = 'border-box';

		this.listHost = append(this.bodyHost, $('div.reader-notes-list'));
		this.listHost.style.overflow = 'auto';
		this.listHost.style.flex = '1 1 auto';
		this.listHost.style.minHeight = '0';
		// DEMOW-0149: the list keeps a line of its own even when the notes box is short, so the box never
		// collapses to nothing (the box takes the room the column has; the list scrolls inside it)
		this.listHost.style.minHeight = '22px';

		// DEMOW-0149: the note detail is a flex COLUMN with three parts, so its title and its buttons keep their own
		// height and its BODY takes the room between them (item 1: at least NOTE_DETAIL_MIN_LINES lines, item 2: the
		// buttons are visible without scrolling the detail). The title is cut with an ellipsis when it is long, so a
		// long title does not take the room the body needs; the body scrolls inside its own box. The detail is put
		// into the notes box (the box is `position: relative`, the detail fills it), so opening a note covers the list
		// instead of pushing the chat and the read aloud box out of the card; "Back to list" (or a click on the note
		// title) closes it and the list is there again. The height is the one the card set (`setDetailHeight`), at
		// least six lines of body plus the room for the title and the buttons; a longer body scrolls inside it. The
		// look (borders, colours) is in media/reader.css (`.reader-notes-detail`), not set here.
		this.detailHost = append(this.element, $('div.reader-notes-detail'));
		this.detailHost.style.display = 'none';
		this.detailHost.style.maxHeight = options.detailHeight ? `${options.detailHeight}px` : NOTE_DETAIL_MAX_SHARE;

		// B8: a selection in the note detail opens the same Reader right-click menu. Registered once
		// (not per shown note) so opening notes again does not stack listeners (B10). A right-click with no
		// selection opens the menu on the words under the pointer (the first line of the body, at most 200
		// characters), so the four actions always have text to act on; the menu is a monaco context menu over
		// the card and one Esc closes it (the shared context menu does), so the detail adds no key handler.
		this._register(addDisposableListener(this.detailHost, EventType.CONTEXT_MENU, e => {
			const selection = selectionTextIn(this.detailHost) || firstLineTextIn(this.detailHost);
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

	/**
	 * DEMOW-0149: the card tells the notes view how much room the note detail may take, in pixels, from the room
	 * its own box has. The detail is then sized against that room (its body scrolls inside it) instead of a share
	 * of a box that is sized by its content; with no note open nothing changes and the list keeps the whole room.
	 * The height is kept for the note drawn next (`showNote`), so a card that re-draws keeps the same detail height.
	 */
	setDetailHeight(px: number | undefined): void {
		this.detailHeightPx = typeof px === 'number' && px > 0 ? Math.floor(px) : undefined;
		this.applyDetailHeight();
	}

	/** Puts the kept detail height on the detail (its own max-height); the body scrolls inside it. */
	private applyDetailHeight(): void {
		this.detailHost.style.maxHeight = this.detailHeightPx ? `${this.detailHeightPx}px` : NOTE_DETAIL_MAX_SHARE;
	}

	/** Re-reads the Note children of the ticket and redraws the list. */
	async refresh(): Promise<void> {
		try {
			this.notes = await readNoteChildren(this.options.ticketFolder, this.options.fileService);
		} catch {
			this.notes = [];
		}
		if (this.disposed) {
			return; // DEMOW-0149: the card was closed while the folders were read: nothing is drawn any more
		}
		this.renderList();
	}

	/** DEMOW-0149: the view is gone (the card was disposed): a refresh that is still reading draws nothing. */
	override dispose(): void {
		this.disposed = true;
		super.dispose();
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
		this.applyDetailHeight(); // the height the card set (setDetailHeight) is on the detail again
		this.detailHost.style.display = 'flex';
		this.detailHost.style.flexDirection = 'column';
		this.detailHost.style.gap = '4px';
		this.detailHost.style.minHeight = '0';
		clearNode(this.detailHost);
		// DEMOW-0149: the detail is a flex COLUMN with three parts, so the title and the buttons keep their own
		// height and the BODY takes the room between them (item 1: at least NOTE_DETAIL_MIN_LINES lines, item 2:
		// the buttons are visible without scrolling the detail). The title is cut with an ellipsis when it is long,
		// so a long title does not take the room the body needs; the body scrolls inside its own box.
		const head = document.createElement('div');
		head.className = 'reader-note-detail-head';
		head.style.display = 'flex';
		head.style.alignItems = 'center';
		head.style.gap = '6px';
		head.style.flexShrink = '0';
		head.style.minWidth = '0';
		const titleEl = document.createElement('div');
		titleEl.className = 'reader-note-detail-title';
		titleEl.textContent = note.title;
		titleEl.style.fontWeight = '700';
		titleEl.style.minWidth = '0';
		titleEl.style.overflow = 'hidden';
		titleEl.style.textOverflow = 'ellipsis';
		titleEl.style.whiteSpace = 'nowrap';
		head.appendChild(titleEl);
		// DEMOW-0149 (item 5): a click on the note title goes back to the list (the detail is closed and the list
		// takes the room again), so another note can be opened from it. The row of the note does the same.
		const back = document.createElement('button');
		back.type = 'button';
		back.className = 'reader-note-back';
		back.textContent = 'Back to list';
		back.style.marginLeft = 'auto';
		back.style.flexShrink = '0';
		head.appendChild(back);
		this.detailHost.appendChild(head);
		this.detailDisposables.add(addDisposableListener(back, EventType.CLICK, () => { void this.closeNote(); }));
		this.detailDisposables.add(addDisposableListener(titleEl, EventType.CLICK, () => { void this.closeNote(); }));

		const body = document.createElement('div');
		body.className = 'reader-note-detail-body reader-doc-markdown';
		body.style.flex = '1 1 auto';
		body.style.minHeight = '0';
		body.style.overflowY = 'auto';
		body.style.userSelect = 'text'; // the words of the body can be selected (item 3)
		body.textContent = 'Loading...';
		this.detailHost.appendChild(body);

		// DEMOW-0149 (item 2): the buttons of the detail are one row of their own under the body, so they are
		// visible without scrolling the detail however long the note text is. Theme colours (media/reader.css).
		const buttons = document.createElement('div');
		buttons.className = 'reader-note-detail-buttons';
		buttons.style.display = 'flex';
		buttons.style.alignItems = 'center';
		buttons.style.gap = '6px';
		buttons.style.flexShrink = '0';
		buttons.style.flexWrap = 'wrap';
		this.detailHost.appendChild(buttons);
		if (note.page) {
			const jump = document.createElement('button');
			jump.type = 'button';
			jump.className = 'reader-note-goto';
			jump.textContent = `Go to page ${note.page}`;
			buttons.appendChild(jump);
			this.detailDisposables.add(addDisposableListener(jump, EventType.CLICK, () => this.options.onSelect?.(note, note.page)));
		}
		// DEMOW-0128 item 3: "Open" the note itself (its ticket page), so a click does more than select a row
		const open = document.createElement('button');
		open.type = 'button';
		open.className = 'reader-note-open';
		open.textContent = 'Open note';
		buttons.appendChild(open);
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

	/**
	 * DEMOW-0149 (item 5): closes the note that is open and gives the room back to the list, so another note can
	 * be opened from it. The rows keep their listeners (they were never cleared), so a click on a row works right
	 * after; only the detail's own buttons go with it.
	 */
	private async closeNote(): Promise<void> {
		this.detailDisposables.clear();
		this.detailHost.style.display = 'none';
		clearNode(this.detailHost);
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

/** DEMOW-0149: the first line of text in `root` (a right-click with no selection opens the menu on it): the first
 *  child of the body that holds text, its text with the line breaks turned into spaces, at most 200 characters. */
function firstLineTextIn(root: HTMLElement): string {
	try {
		for (const child of Array.from(root.children)) {
			const text = (child.textContent ?? '').trim().replace(/\s+/g, ' ');
			if (text) {
				return text.slice(0, 200);
			}
		}
		return (root.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
	} catch {
		return '';
	}
}
