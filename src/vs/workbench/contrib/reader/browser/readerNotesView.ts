/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IReaderSelectionContext } from './readerDocumentView.js';
import { IReaderNoteEntry, noteBodySections, noteCardText, readChatNote, chatNoteWithText, readNoteChildren, readNoteBodyText, splitMyNotesSection } from '../common/readerNotes.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { ReaderNoteEditor } from './readerNoteEditor.js';
import { IReaderAudioClip } from '../common/reader.js';
import { ReaderAudioPlayer } from './readerTts.js';
import { readerReadings } from './readerReadings.js';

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
	noteBodySections,
	noteCardText,
	pageMentionIn,
	parseNoteMeta,
	parseTicketMetaFields,
	readFirstTicketFile,
	readNoteBodyText,
	readNoteChildren,
	readNoteMeta,
	readNoteTitle,
	sourceNameIn,
	splitMyNotesSection,
	stripTicketFrontMatter
} from '../common/readerNotes.js';
export type { IReaderNoteEntry, IParsedNoteMeta, IReaderNoteFileService, INoteBodySections } from '../common/readerNotes.js';

/**
 * UI-178 Reader / DEMOW-0159 (Notes cards): the right column's upper half — the Notes of this ticket. It is ONE
 * column of small cards: a plain note card for every Note child ticket of the current ticket and a voice card for
 * every reading aloud clip, sorted by the time they were made (earliest on top, newest at the bottom). The separate
 * "Read aloud" box and the separate note detail page are gone: a card expands in place when it is clicked (its text
 * shows all of it, a click again folds it back) and its Source button (top right, a codicon) jumps the document back
 * to the passage the card was made from. A reading whose Note child ticket was made by that very reading is shown
 * only as its voice card (one card per reading, no second identical note).
 *
 * A child folder is a note when its real ticket file carries `- **Ticket Type`: note` — read with the project's own
 * ticket readers (see common/readerNotes.ts). The workspace ticket code is never assumed (A2: any workspace works);
 * the note's creation time comes from the real `- **Created At`: ...` field, the voice card's from the clip itself.
 * The list never looks for a `note.md` file.
 */

export interface IReaderNotesViewOptions {
	readonly ticketFolder: URI;
	readonly fileService: IFileService;
	/**
	 * DEMOW-0159: the card this notes view belongs to (the widget's card id). A living reading of a voice card is
	 * found by it, so a card that is drawn again keeps the sound of the reading it replaces.
	 */
	readonly cardId?: string;
	/** A card's Source button was pressed: the document goes back to that source (file, page, the card's text). */
	readonly onSourceClick?: (source: { fileName?: string; page?: number; text?: string }) => void;
	/** A right-click in a card with the selection context (B8: the same Reader menu). */
	readonly onContextMenu?: (context: IReaderSelectionContext, x: number, y: number) => void;
	/** Card 10: writes a changed note into its ticket (only notes made of chat messages can be changed in their card). */
	readonly onSaveNote?: (note: IReaderNoteEntry, title: string, description: string) => Promise<void>;
	/** Card 10: asks whether the changed words of a note may go. */
	readonly mayDiscard?: () => Promise<boolean>;
	/** Card 10: opens a link in a note. */
	readonly openLink?: (link: string) => void;
	/** Where a voice card's row draw writes its start facts (diagnostic lines). */
	readonly log?: (line: string) => void;
}

/** The workbench theme colours the notes view controls use (B9: readable in dark AND light). */
const NOTES_THEME = {
	buttonSecondaryBackground: 'var(--vscode-button-secondaryBackground)',
	buttonSecondaryForeground: 'var(--vscode-button-secondaryForeground)',
	panelBorder: 'var(--vscode-panel-border)',
	editorForeground: 'var(--vscode-editor-foreground)',
	descriptionForeground: 'var(--vscode-descriptionForeground)'
};

/**
 * DEMOW-0159 (item 5): the notes list of a card kept across a page re-draw. A card-value save (a Read aloud, a
 * document scroll) can re-draw the ticket page, which builds the card anew: the same cards come back and the list
 * then stands where it stood before (a Source click must not move the list). The keys of the last render say whether
 * the new render shows the SAME cards (a re-draw: keep the scroll) or new ones (scroll the new card into view).
 */
interface INotesListState {
	readonly keys: readonly string[];
	readonly top: number;
}
const notesListStates = new Map<string, INotesListState>();

/**
 * DEMOW-0159 (item 2): the cards the user opened, by card id. A click on a card is the ONLY thing that opens or
 * folds one; every render rebuilds the cards, so the open state is kept here and put back on the cards a render
 * builds — an expanded card stays expanded when the list is drawn again (a Read aloud, a card-value save, a Source
 * click that refreshes the notes).
 */
const notesOpenStates = new Map<string, Set<string>>();

/** Card 10: the notes being edited, by card id and note id: the box and what is written in it stay when the card is drawn again. */
const noteEditors = new Map<string, ReaderNoteEditor>();

/** The open-card set of one card (created on first use). */
function openCardsFor(cardId: string): Set<string> {
	let set = notesOpenStates.get(cardId);
	if (!set) {
		set = new Set();
		notesOpenStates.set(cardId, set);
	}
	return set;
}

export class ReaderNotesView extends Disposable {

	private readonly element: HTMLElement;
	private readonly listHost: HTMLElement;
	private readonly options: IReaderNotesViewOptions;
	private readonly refreshBtn: HTMLButtonElement;
	private notes: IReaderNoteEntry[] = [];
	/** DEMOW-0159: the reading aloud clips of the card; every clip is one voice card in the same column. */
	private clips: readonly IReaderAudioClip[] = [];
	/** The voice cards shown in the list (B4: one playable row per clip), rebuilt when the clips change. */
	private audioPlayers: ReaderAudioPlayer[] = [];
	/** DEMOW-0159: the keys of the cards drawn by the last render; a card whose key is new scrolls into view. */
	private readonly knownKeys = new Set<string>();
	/** DEMOW-0159: the scroll position the last render chose; every card body that finishes loading puts the list
	 *  back to it (the list grows while the bodies fill in, and a scroll set too early is clamped). */
	private pendingTop: number | undefined;
	/** DEMOW-0159 (item 1): the last card that arrived in the current render (a note just made, a voice just read):
	 *  the card the list keeps fully in view while the card's content is still growing (the note bodies load one by
	 *  one, a voice card grows when its audio loads). */
	private freshTarget: HTMLElement | undefined;
	/** DEMOW-0159 (item 1): the key of the card that just arrived, kept across re-draws: a re-draw rebuilds every
	 *  card, so the fresh card of the render before is found again by its key and stays the card the list keeps in
	 *  view while its content grows (the watch of {@link keepFreshInView} re-arms on every render that still shows it). */
	private freshKey: string | undefined;
	/** DEMOW-0159 (A): the ticks that moved nothing while the watch runs (the card stopped growing: the watch ends). */
	private freshStill = 0;
	/** DEMOW-0159: the keys of the cards of the current render (the kept place of this card is saved with them). */
	private lastKeys: readonly string[] = [];
	/** DEMOW-0159 (item 1): the handle of the keep-fresh-in-view watch (undefined: no watch runs). */
	private freshWatch: number | undefined;
	/**
	 * DEMOW-0159 (A): true once the user scrolled the list themselves. From that moment the list stands where the user
	 * put it: the keep-fresh-in-view watch stops and every later render keeps this place instead of pulling the list
	 * back to the card that just arrived.
	 */
	private userScrolled = false;
	/** DEMOW-0159 (A): the place the list stands at now (a scroll the view made itself or the user's own). */
	private chosenTop: number | undefined;
	/** DEMOW-0159 card 6 (D): true when the card that just arrived is a NOTE the user made. A note of the user is put
	 *  into view even after the user scrolled the list; a re-draw, a page turn or another note keeps the place the
	 *  user chose (see scrollFreshIntoView / keepFreshInView). */
	private freshUserNote = false;
	/** DEMOW-0159 (item 2): the cards the user opened (a click on the card is the only thing that changes it); a
	 *  render rebuilds the cards and puts the open state back on them. Shared by the views of one card. */
	private readonly openCards: Set<string>;
	/** DEMOW-0149: true once dispose() ran (a refresh that is still reading then draws nothing). */
	private disposed = false;
	/** DEMOW-0159 item 5: true once the Note children of this ticket were read. A render before that shows the voice
	 *  cards only (the notes are still on their way) and is not the whole list: it leaves the list where it stands and
	 *  does not replace the kept place of this card, so a re-draw (a card save, a Source click) never moves the list
	 *  to its end on the way to the whole one. */
	private notesRead = false;
	/** The listeners of the cards drawn by the LAST render (B10). Every render clears it first and puts its own
	 *  listeners in it, so a card list of 30 notes does not keep 30 old card listeners alive. The refresh button's
	 *  own listener is registered once in the constructor and is not in here. */
	private readonly listDisposables = new DisposableStore();

	constructor(parent: HTMLElement, options: IReaderNotesViewOptions) {
		super();
		this.options = options;
		// DEMOW-0159 (item 2): the open cards of this card are shared by every view of it (a re-draw builds a new
		// view; the cards the user opened stay open). A view without a card id keeps its own set.
		this.openCards = options.cardId ? openCardsFor(options.cardId) : new Set<string>();
		this.element = append(parent, $('div.reader-notes-view'));
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		// the notes view fills the box it is put in (a flex child of a column takes `flex: 1 1 auto` with
		// `min-height: 0`); the box itself takes the room of the column and does not grow past it.
		this.element.style.flex = '1 1 auto';
		// fixed height: the card list scrolls inside it instead of stretching the card (A5)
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
		// B10: the listeners of the cards live in their own store; a new render clears it first, so a re-draw does
		// not stack listeners. DEMOW-0149: a refresh whose read takes longer than the life of this view must not put
		// listeners into a store that is disposed already.
		this._register(this.listDisposables);
		this.disposed = false;

		// DEMOW-0159: the list is a column of small cards; it scrolls inside the notes box instead of stretching
		// the card (A5 stays). The classes carry the look (media/reader.css); nothing here hard-codes a colour.
		this.listHost = append(this.element, $('div.reader-notes-list'));
		// DEMOW-0159 (A): a scroll of the user ends the keep-fresh-in-view watch for good — the list then stands where
		// the user put it, also when the note bodies finish loading or the list is drawn again. A scroll this view made
		// itself (a card put in view) is told apart by its place and only moves the list, it does not end the watch.
		this.chosenTop = this.listHost.scrollTop;
		this._register(addDisposableListener(this.listHost, 'scroll', () => {
			if (this.disposed) {
				return;
			}
			const top = this.listHost.scrollTop;
			if (this.chosenTop !== undefined && Math.abs(top - this.chosenTop) <= 2) {
				return; // a scroll this view made itself
			}
			this.userScrolled = true;
			this.chosenTop = top;
			if (this.options.cardId && this.notesRead) {
				notesListStates.set(this.options.cardId, { keys: this.lastKeys, top });
			}
		}));
	}

	/** DEMOW-0159 (A): puts the list where the view wants it (a scroll the view itself; {@link chosenTop} tells it apart from a scroll of the user). */
	private setTop(top: number): void {
		this.chosenTop = top;
		this.listHost.scrollTop = top;
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	/** DEMOW-0159: the reading aloud clips of the card (set by the widget before / after a Read aloud). */
	setClips(clips: readonly IReaderAudioClip[] | undefined): void {
		this.clips = clips ?? [];
		if (!this.disposed) {
			this.renderList();
		}
	}

	/** Re-reads the Note children of the ticket and redraws the card list. */
	async refresh(): Promise<void> {
		try {
			this.notes = await readNoteChildren(this.options.ticketFolder, this.options.fileService);
		} catch {
			this.notes = [];
		}
		// DEMOW-0159 item 5: the notes of this ticket are known from now on, so the render that follows is a whole
		// one and its scroll choice stands (see renderList)
		this.notesRead = true;
		if (this.disposed) {
			return; // DEMOW-0149: the card was closed while the folders were read: nothing is drawn any more
		}
		this.renderList();
	}

	/** DEMOW-0149: the view is gone (the card was disposed): a refresh that is still reading draws nothing. */
	override dispose(): void {
		this.disposed = true;
		// the keep-fresh-in-view watch stops with the view (DEMOW-0159 item 1)
		if (this.freshWatch !== undefined) {
			mainWindow.clearTimeout(this.freshWatch);
			this.freshWatch = undefined;
		}
		// the voice cards hand their living readings over (the sound goes on in the page until the next card
		// takes it), then go down themselves
		for (const player of this.audioPlayers) {
			if (player.keepsReading) {
				player.takeAudio(this.listHost.scrollTop);
			}
			player.dispose();
		}
		this.audioPlayers = [];
		super.dispose();
	}

	/** One column of small cards: the note cards and the voice cards of this ticket, earliest on top. */
	private renderList(): void {
		// B10: the cards drawn before are gone, so their listeners go too (no pile-up on every render)
		this.listDisposables.clear();
		const boxTop = this.audioPlayers.length ? this.listHost.scrollTop : undefined;
		for (const player of this.audioPlayers) {
			if (player.keepsReading) {
				player.takeAudio(boxTop); // the living reading waits for the card that takes it over
			}
			player.dispose();
		}
		this.audioPlayers = [];
		const typing = [...noteEditors.values()].find(editor => editor.hasFocus && this.listHost.contains(editor.element));
		clearNode(this.listHost);
		if (this.disposed) {
			return;
		}
		const clips = this.clips;
		// DEMOW-0159 item 4: one card per reading. The Note child ticket a Read aloud made carries the same text;
		// its voice card stands for it, so the note itself is not drawn a second time. The clip carries the note's
		// folder as a URI (what the conversion service returned), the note knows its own id and URI.
		const hidden = new Set(clips.map(c => c.noteTicket).filter((t): t is string => !!t));
		const items: Array<{ time: number; kind: 'note' | 'clip'; note?: IReaderNoteEntry; clip?: IReaderAudioClip }> = [];
		for (const note of this.notes) {
			if (!hidden.has(note.id) && !hidden.has(note.uri.toString())) {
				items.push({ time: note.createdAt ?? 0, kind: 'note', note });
			}
		}
		for (const clip of clips) {
			items.push({ time: clip.createdAt ?? 0, kind: 'clip', clip });
		}
		// DEMOW-0159 item 2: sorted by the time they were made, earliest on top, new at the bottom. Array#sort is
		// stable, so cards with the same time keep the order above (notes first, then clips).
		items.sort((a, b) => a.time - b.time);
		if (items.length === 0) {
			this.lastKeys = [];
			this.freshTarget = undefined;
			this.freshKey = undefined;
			append(this.listHost, $('div.reader-notes-empty', undefined, 'No notes yet. Select text in the document and choose Make note.')).style.fontSize = '11px';
			if (this.options.cardId && this.notesRead) {
				notesListStates.set(this.options.cardId, { keys: [], top: 0 });
			}
			return;
		}
		// DEMOW-0159 item 5: the keys of the cards this render will show; the state of the last render of this card
		// (if any) says whether this render is a re-draw of the same cards or new ones
		const keys = items.map(item => (item.kind === 'note' ? `note:${item.note!.id}` : clipKey(item.clip!)));
		const savedState = this.options.cardId ? notesListStates.get(this.options.cardId) : undefined;
		const isRedraw = !!savedState && savedState.keys.length === keys.length && savedState.keys.every((k, i) => k === keys[i]);
		// DEMOW-0159 item 3: a card the list did not show before (a note just made, a voice just read) is a NEW card,
		// judged against the cards of the LAST render of this card - which lived in another view when the ticket page
		// drew itself again, so a per-view set would call every card new and scroll the list to its end.
		const added = new Set(keys.filter(k => !savedState || !savedState.keys.includes(k)));
		const fresh: HTMLElement[] = [];
		const built: Array<{ key: string; card: HTMLElement }> = [];
		for (const item of items) {
			const card = item.kind === 'note'
				? this.buildNoteCard(item.note!)
				: this.buildAudioCard(item.clip!);
			const key = item.kind === 'note' ? `note:${item.note!.id}` : clipKey(item.clip!);
			built.push({ key, card });
			// DEMOW-0159: the card states its kind and the time it was made on itself (a real check in the running
			// app can read the order and the times from the DOM)
			card.setAttribute('data-reader-card-kind', item.kind);
			card.setAttribute('data-reader-card-time', String(item.time));
			// DEMOW-0159 (item 2): a card the user opened stays open when the list is drawn again (only a click on
			// the card folds or opens it)
			if (this.openCards.has(key)) {
				card.classList.add('reader-note-card-open');
			}
			if (added.has(key)) {
				this.knownKeys.add(key);
				fresh.push(card);
			}
		}
		this.lastKeys = keys;
		// DEMOW-0159 item 5: a re-draw of the same cards (a card-value save, a Source click) leaves the list where
		// the user left it. DEMOW-0159 item 3: a card that is new (a note just made, a voice just read) appears at
		// the bottom and is scrolled to where it is visible; a re-draw with no new card stands where the user left it.
		// DEMOW-0159 (item 1): the card that just arrived is kept fully in view while its content is still growing
		// (the note bodies load one by one, a voice card grows when its audio loads): every place the card grows
		// scrolls it into view again (see scrollFreshIntoView). A re-draw rebuilds every card, so the card that just
		// arrived is found again by its key and stays the fresh card of this render (its content keeps growing while
		// the re-draw runs).
		if (fresh.length) {
			this.freshKey = keys[keys.length - 1];
		}
		this.freshTarget = this.freshKey ? built.find(b => b.key === this.freshKey)?.card : undefined;
		if (!this.freshTarget) {
			this.freshKey = undefined;
		}
		// DEMOW-0159 card 6 (D): the card that just arrived is a note the user made -> it is put into view even when the
		// user had scrolled the list before; a voice card or a re-draw keeps the place the user chose.
		this.freshUserNote = this.freshTarget?.getAttribute('data-reader-card-kind') === 'note';
		if (this.userScrolled && !this.freshUserNote) {
			// DEMOW-0159 (A): the user moved the list: it stands where the user left it, also when it is drawn again
			this.setTop(this.chosenTop ?? 0);
		} else if (!this.notesRead) {
			// the notes are still on their way: the list keeps the place it stands at (its top on a card that just
			// opened) and the kept place of this card is left as it was
			this.pendingTop = this.listHost.scrollTop;
		} else if (isRedraw && !this.freshTarget) {
			this.setTop(savedState!.top);
		} else if (boxTop !== undefined && !this.freshTarget) {
			this.setTop(boxTop);
		}
		// DEMOW-0159 (item 1): while the list shows the card that just arrived, it is put fully in view when it is
		// not (a re-draw rebuilds the cards, so the scroll of the render before is gone with them) and the watch of
		// keepFreshInView keeps it there while its content grows (the watch is re-armed on every render that shows it).
		if (this.freshTarget && (!this.userScrolled || this.freshUserNote)) {
			this.scrollFreshIntoView();
			this.keepFreshInView();
		}
		if (this.options.cardId && this.notesRead) {
			notesListStates.set(this.options.cardId, { keys, top: this.listHost.scrollTop });
		}
		typing?.focus();
		// DEMOW-0159: the note bodies load one by one (a "Loading..." placeholder first); while they fill in the
		// list grows and the scroll set above can be clamped. Every card that finishes loading puts the list back
		// to this place, so the position the render chose stands when the content is there.
		this.pendingTop = this.listHost.scrollTop;
	}

	/**
	 * DEMOW-0159 (item 1): puts the card that just arrived (the last new card of the current render) fully in view,
	 * also while its content is still growing — a note body that finishes loading, a voice card whose audio loads
	 * and shows its playback line — so the whole new card stays visible. The place the scroll lands on becomes the
	 * kept place of this card (the list stands where the new card is, however tall the card grew). A short keep
	 * follows (see keepFreshInView): a re-draw after the arrival must not scroll the new card out of view again.
	 */
	private scrollFreshIntoView(): void {
		const target = this.freshTarget;
		if (this.disposed || !target || !target.isConnected || (this.userScrolled && !this.freshUserNote)) {
			return; // nothing arrived, the render is gone, or the user moved the list where it stays (DEMOW-0159 A)
		}
		const list = this.listHost;
		const lr = list.getBoundingClientRect();
		const r = target.getBoundingClientRect();
		if (r.height > 0 && r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1) {
			// the new card is fully in view already: the list stands where it stands
			this.pendingTop = list.scrollTop;
			return;
		}
		// the new card is put at the BOTTOM of the list: its bottom sits on the bottom edge of the list, so the
		// whole card is in view, also when it grows while it is scrolled to (a growing card grows downward and its
		// bottom follows). The position is set by hand: a scrollIntoView on the card can scroll an ancestor box of
		// the list instead of the list itself, which would leave the card out of view.
		this.setTop(list.scrollTop + (r.bottom - lr.bottom));
		this.pendingTop = list.scrollTop;
		if (this.options.cardId && this.notesRead) {
			notesListStates.set(this.options.cardId, { keys: this.lastKeys, top: list.scrollTop });
		}
		this.keepFreshInView();
	}

	/** DEMOW-0159 (item 1 / A): keeps the new card in view while its content grows (a note body that loads, a voice card
	 *  whose audio loads), so the whole new card stays visible. The watch ends as soon as the user scrolls the list
	 *  themselves (from then on the list stands where the user put it), when the card is gone, or when the card stopped
	 *  growing — no fixed window, so the list is never held still for a few seconds. */
	private keepFreshInView(): void {
		if (this.freshWatch !== undefined) {
			return; // the watch runs already
		}
		this.freshStill = 0; // ticks in a row that moved nothing (the card stopped growing)
		const tick = () => {
			this.freshWatch = undefined;
			if (this.disposed || (this.userScrolled && !this.freshUserNote)) {
				return; // the card is gone, or the user moved the list: the watch ends and the list stays where it stands
			}
			const target = this.freshTarget;
			if (!target || !target.isConnected) {
				return;
			}
			const list = this.listHost;
			const lr = list.getBoundingClientRect();
			const r = target.getBoundingClientRect();
			if (r.height > 0 && (r.top < lr.top - 1 || r.bottom > lr.bottom + 1)) {
				// the new card is not (fully) in the list any more: put it back at the bottom of the list
				this.setTop(list.scrollTop + (r.bottom - lr.bottom));
				this.pendingTop = list.scrollTop;
				if (this.options.cardId && this.notesRead) {
					notesListStates.set(this.options.cardId, { keys: this.lastKeys, top: list.scrollTop });
				}
				this.freshStill = 0; // the card is still growing: keep watching
			} else {
				this.freshStill++;
			}
			if (this.freshStill < 3) {
				this.freshWatch = mainWindow.setTimeout(tick, 100);
			}
		};
		this.freshWatch = mainWindow.setTimeout(tick, 100);
	}

	/** One plain note card: the note's own text, a Source button top right, a click expands it in place. */
	private buildNoteCard(note: IReaderNoteEntry): HTMLElement {
		const card = append(this.listHost, $('div.reader-note-card', { 'data-reader-note': note.id }));
		this.decorateCard(card, `note:${note.id}`);
		if (note.source) {
			const source = append(card, this.makeSourceButton(note.source, note.page));
			this.listDisposables.add(addDisposableListener(source, EventType.CLICK, e => {
				e.stopPropagation(); // the Source button does not expand or fold the card (item 5)
				// (the words of a chat are not in the document: its note goes to the page alone)
				this.options.onSourceClick?.({ fileName: note.source, page: note.page, text: note.fromChat ? undefined : note.excerpt || note.title });
			}));
		}
		const text = append(card, $('div.reader-note-card-text'));
		const title = append(text, $('div.reader-note-card-title', undefined, note.title));
		title.style.fontWeight = '600';
		const body = append(text, $('div.reader-note-card-body'));
		body.textContent = 'Loading...';
		// the user's own words under `## My notes`, shown only when there are some (item 3) and only while the
		// card is expanded (the CSS shows it with `.reader-note-card-open`)
		const myNotes = append(card, $('div.reader-note-card-mynotes'));
		void (async () => {
			const read = await readNoteBodyText(note, this.options.fileService).catch(() => '');
			if (this.disposed || !card.isConnected) {
				return;
			}
			const chat = note.fromChat ? readChatNote(read) : undefined;
			if (chat) {
				this.fillChatCard(card, body, note, chat);
				this.afterBody();
				return;
			}
			const split = splitMyNotesSection(read || note.excerpt || '(empty note)');
			// DEMOW-0159 (items 6 and 7): the card shows the quote without its `>` prefix (it starts at the left
			// edge) and without the `(Source: ...)` line (the Source button's tooltip says the source alone); the
			// note FILE keeps its text exactly as written.
			body.textContent = noteCardText(split.main) || note.excerpt || '(empty note)';
			const myNotesText = split.myNotes ? noteCardText(split.myNotes) : '';
			if (myNotesText) {
				append(myNotes, $('div.reader-note-card-mynotes-title', undefined, 'My notes'));
				append(myNotes, $('div.reader-note-card-mynotes-body', undefined, myNotesText));
			}
			// DEMOW-0159 (A): the body filled in, the list grew; the card that just arrived stays fully in view and the
			// list stands where the render chose it — and when the user has scrolled the list, it stays where the user put it
			this.afterBody();
		})();
		return card;
	}

	private afterBody(): void {
		this.scrollFreshIntoView();
		if (this.pendingTop !== undefined && (!this.userScrolled || this.freshUserNote)) {
			this.setTop(this.pendingTop);
		}
	}

	/** Card 10: a note made of chat messages: their Markdown, and Edit, which changes title and text in the card. */
	private fillChatCard(card: HTMLElement, body: HTMLElement, note: IReaderNoteEntry, chat: { readonly head: string; readonly text: string }): void {
		const openLink = this.options.openLink;
		const text = this.listDisposables.add(renderMarkdown(new MarkdownString(chat.text), openLink ? { actionHandler: link => openLink(link) } : {}));
		body.replaceChildren(text.element);
		body.classList.add('reader-note-card-markdown');
		if (!this.options.onSaveNote) {
			return;
		}
		const key = `${this.options.cardId ?? ''}|${note.id}`;
		const edit = append(card, $<HTMLButtonElement>('button.reader-note-card-edit', { type: 'button', title: 'Change the title and the text of this note' }));
		edit.textContent = 'Edit';
		const open = (editor: ReaderNoteEditor) => {
			noteEditors.set(key, editor);
			editor.host = {
				save: (title, changed) => this.options.onSaveNote!(note, title, chatNoteWithText(chat.head, changed)),
				mayDiscard: async () => await this.options.mayDiscard?.() ?? true,
				close: () => {
					noteEditors.delete(key);
					editor.element.remove();
					card.classList.remove('reader-note-card-editing');
					void this.refresh();
				}
			};
			card.classList.add('reader-note-card-editing');
			append(card, editor.element);
		};
		this.listDisposables.add(addDisposableListener(edit, EventType.CLICK, e => {
			e.stopPropagation();
			const editor = new ReaderNoteEditor({ title: note.title, text: chat.text });
			open(editor);
			editor.fitInto(this.listHost.clientHeight);
			editor.focus();
			const list = this.listHost.getBoundingClientRect(), r = card.getBoundingClientRect();
			if (r.bottom > list.bottom || r.top < list.top) {
				this.setTop(this.listHost.scrollTop + r.top - list.top);
			}
		}));
		const editing = noteEditors.get(key);
		if (editing) {
			open(editing);
		}
	}

	/** One voice card: the reading aloud player (play / pause + the words it speaks) in a card, Source button top right. */
	private buildAudioCard(clip: IReaderAudioClip): HTMLElement {
		// the player builds its own row inside the card; the card class goes on its element, so one card is one
		// element with a border and the gap to the next card (item 2)
		const player = new ReaderAudioPlayer(this.listHost, clip, this.options.fileService, this.options.cardId);
		player.domNode.classList.add('reader-note-card', 'reader-audio-card');
		this.audioPlayers.push(player);
		this.decorateCard(player.domNode, clipKey(clip));
		if (clip.source) {
			const source = this.makeSourceButton(clip.source, clip.page);
			// DEMOW-0159 (item 8): the two buttons stand together at the top right of the card — the play button
			// first, the Source button right next to it (the button row is right-aligned, media/reader.css)
			player.actions.append(source);
			this.listDisposables.add(addDisposableListener(source, EventType.CLICK, e => {
				e.stopPropagation(); // the Source button does not expand or fold the card (item 5)
				this.options.onSourceClick?.({ fileName: clip.source, page: clip.page, text: clip.text });
			}));
		}
		// a fact written on the card: `autoplay` = it starts by itself, `carried` = it goes on with the sound of the
		// card before it, `ready` = it waits for a press
		const reading = clip.fileName ? readerReadings.find(this.options.cardId ?? '', clip) : undefined;
		const draw = !reading ? 'ready' : reading.loaded ? 'carried' : reading.wantsPlay ? 'autoplay' : 'ready';
		player.domNode.setAttribute('data-reader-audio-draw', draw);
		if (reading) {
			this.options.log?.(`[Reader] row draw: ${clip.fileName} ${draw}`);
			player.adoptAudio(reading.audio, reading);
		}
		// DEMOW-0159 (item 5): the note of this reading (the Note ticket the read aloud made, hidden as its own
		// card) is shown AS PART OF the voice card: an "Add to note" answer and the user's own words under
		// `## My notes`, below the spoken text and only while the card is expanded. A note without either adds
		// nothing (no "My notes" title is drawn at all).
		const note = this.noteEntryForClip(clip);
		if (note) {
			const sectionsBox = append(player.domNode, $('div.reader-note-card-mynotes'));
			void (async () => {
				const read = await readNoteBodyText(note, this.options.fileService).catch(() => '');
				if (this.disposed || !player.domNode.isConnected) {
					return;
				}
				const sections = noteBodySections(read);
				if (sections.answer) {
					append(sectionsBox, $('div.reader-note-card-mynotes-title', undefined, 'Answer from the chat'));
					append(sectionsBox, $('div.reader-note-card-mynotes-body', undefined, sections.answer));
				}
				if (sections.myNotes) {
					append(sectionsBox, $('div.reader-note-card-mynotes-title', undefined, 'My notes'));
					append(sectionsBox, $('div.reader-note-card-mynotes-body', undefined, sections.myNotes));
				}
				if (sectionsBox.childElementCount === 0) {
					sectionsBox.remove(); // the note has nothing to show: no section, no title
				}
				// the card grew while it is expanded; a card that just arrived stays fully in view
				this.scrollFreshIntoView();
			})();
		}
		void player.load(this.options.ticketFolder, draw === 'autoplay').then(() => { this.scrollFreshIntoView(); });
		return player.domNode;
	}

	/**
	 * DEMOW-0159 (item 5): the note a voice card belongs to, from the clip's `noteTicket` (the Note child ticket
	 * the read aloud made): one of the notes of the list when the list holds it (matched by id or folder), else
	 * the note folder itself (the clip carries the note's id or folder URI), read with the same reader the list
	 * uses. `undefined` when the clip has no note.
	 */
	private noteEntryForClip(clip: IReaderAudioClip): IReaderNoteEntry | undefined {
		const ticket = (clip.noteTicket ?? '').trim();
		if (!ticket) {
			return undefined;
		}
		const listed = this.notes.find(n => n.id === ticket || n.uri.toString() === ticket || n.uri.path === ticket || n.uri.path.endsWith(`/${ticket}`));
		if (listed) {
			return listed;
		}
		// the clip carries the note's folder as a URI (what the conversion service returned) or as a bare id
		const uri = /^[a-z][a-z0-9+.-]*:\/\//i.test(ticket) ? URI.parse(ticket) : URI.joinPath(this.options.ticketFolder, ticket);
		return { uri, id: uri.path.split('/').pop() ?? ticket, title: '', excerpt: '' };
	}

	/** The shared card behaviour: a click expands / folds it in place (a selection in the card does not), a
	 *  right-click opens the Reader menu on the selection (B8: Ask AI, Make note, Read aloud, Make ticket). */
	private decorateCard(card: HTMLElement, key: string): void {
		this.listDisposables.add(addDisposableListener(card, EventType.CLICK, () => {
			// item 4: a mouse selection in the card does not expand or fold it
			if (selectionTextIn(card)) {
				return;
			}
			// DEMOW-0159 (item 2): only a click on the card opens or folds it, and the state is kept (the render
			// rebuilds the cards and puts the open state back on them)
			const open = card.classList.toggle('reader-note-card-open');
			if (open) {
				this.openCards.add(key);
			} else {
				this.openCards.delete(key);
			}
		}));
		this.listDisposables.add(addDisposableListener(card, EventType.CONTEXT_MENU, e => {
			if (card.classList.contains('reader-note-card-editing')) {
				return; // (the text box has its own menu)
			}
			const selection = selectionTextIn(card) || firstLineTextIn(card);
			if (!selection) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			this.options.onContextMenu?.({ place: 'note', text: selection }, e.clientX, e.clientY);
		}));
	}

	/** The Source button of a card: a codicon icon button, its tooltip says which file and page it came from. */
	private makeSourceButton(fileName: string, page?: number): HTMLElement {
		const button = $('button.reader-note-card-source', { type: 'button' });
		const icon = append(button, $('span'));
		icon.className = ThemeIcon.asClassName(Codicon.goToFile);
		button.title = page && page > 0 ? `Source: ${fileName}, page ${page}` : `Source: ${fileName}`;
		button.setAttribute('aria-label', button.title);
		return button;
	}
}

/** The key of a voice card: its file when it has one, else its text (a browser-voice clip has no file). */
function clipKey(clip: IReaderAudioClip): string {
	return `clip:${clip.fileName || clip.text}`;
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
 *  child of the card that holds text, its text with the line breaks turned into spaces, at most 200 characters. */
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