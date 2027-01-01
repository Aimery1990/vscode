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
import { IReaderNoteEntry, readNoteChildren, readNoteBodyText, splitMyNotesSection } from '../common/readerNotes.js';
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
export type { IReaderNoteEntry, IParsedNoteMeta, IReaderNoteFileService } from '../common/readerNotes.js';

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
		for (const item of items) {
			const card = item.kind === 'note'
				? this.buildNoteCard(item.note!)
				: this.buildAudioCard(item.clip!);
			const key = item.kind === 'note' ? `note:${item.note!.id}` : clipKey(item.clip!);
			// DEMOW-0159: the card states its kind and the time it was made on itself (a real check in the running
			// app can read the order and the times from the DOM)
			card.setAttribute('data-reader-card-kind', item.kind);
			card.setAttribute('data-reader-card-time', String(item.time));
			if (added.has(key)) {
				this.knownKeys.add(key);
				fresh.push(card);
			}
		}
		// DEMOW-0159 item 5: a re-draw of the same cards (a card-value save, a Source click) leaves the list where
		// the user left it. DEMOW-0159 item 3: a card that is new (a note just made, a voice just read) appears at
		// the bottom and is scrolled to where it is visible; a re-draw with no new card stands where the user left it.
		if (!this.notesRead) {
			// the notes are still on their way: the list keeps the place it stands at (its top on a card that just
			// opened) and the kept place of this card is left as it was
			this.pendingTop = this.listHost.scrollTop;
		} else if (isRedraw) {
			this.listHost.scrollTop = savedState!.top;
		} else if (fresh.length) {
			const last = fresh[fresh.length - 1];
			if (typeof last.scrollIntoView === 'function') {
				last.scrollIntoView({ block: 'nearest' });
			}
		} else if (boxTop !== undefined) {
			this.listHost.scrollTop = boxTop;
		}
		if (this.options.cardId && this.notesRead) {
			notesListStates.set(this.options.cardId, { keys, top: this.listHost.scrollTop });
		}
		// DEMOW-0159: the note bodies load one by one (a "Loading..." placeholder first); while they fill in the
		// list grows and the scroll set above can be clamped. Every card that finishes loading puts the list back
		// to this place, so the position the render chose stands when the content is there.
		this.pendingTop = this.listHost.scrollTop;
	}

	/** One plain note card: the note's own text, a Source button top right, a click expands it in place. */
	private buildNoteCard(note: IReaderNoteEntry): HTMLElement {
		const card = append(this.listHost, $('div.reader-note-card', { 'data-reader-note': note.id }));
		this.decorateCard(card);
		if (note.source) {
			const source = append(card, this.makeSourceButton(note.source, note.page));
			this.listDisposables.add(addDisposableListener(source, EventType.CLICK, e => {
				e.stopPropagation(); // the Source button does not expand or fold the card (item 5)
				this.options.onSourceClick?.({ fileName: note.source, page: note.page, text: note.excerpt || note.title });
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
			const split = splitMyNotesSection(read || note.excerpt || '(empty note)');
			body.textContent = split.main || note.excerpt || '(empty note)';
			if (split.myNotes) {
				append(myNotes, $('div.reader-note-card-mynotes-title', undefined, 'My notes'));
				append(myNotes, $('div.reader-note-card-mynotes-body', undefined, split.myNotes));
			}
			// DEMOW-0159: the body filled in, the list grew; put it back to the place the render chose
			if (this.pendingTop !== undefined) {
				this.listHost.scrollTop = this.pendingTop;
			}
		})();
		return card;
	}

	/** One voice card: the reading aloud player (play / pause + the words it speaks) in a card, Source button top right. */
	private buildAudioCard(clip: IReaderAudioClip): HTMLElement {
		// the player builds its own row inside the card; the card class goes on its element, so one card is one
		// element with a border and the gap to the next card (item 2)
		const player = new ReaderAudioPlayer(this.listHost, clip, this.options.fileService, this.options.cardId);
		player.domNode.classList.add('reader-note-card', 'reader-audio-card');
		this.audioPlayers.push(player);
		this.decorateCard(player.domNode);
		if (clip.source) {
			const source = this.makeSourceButton(clip.source, clip.page);
			player.actions.insertBefore(source, player.actions.firstChild ?? null);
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
		void player.load(this.options.ticketFolder, draw === 'autoplay');
		return player.domNode;
	}

	/** The shared card behaviour: a click expands / folds it in place (a selection in the card does not), a
	 *  right-click opens the Reader menu on the selection (B8: Ask AI, Make note, Read aloud, Make ticket). */
	private decorateCard(card: HTMLElement): void {
		this.listDisposables.add(addDisposableListener(card, EventType.CLICK, () => {
			// item 4: a mouse selection in the card does not expand or fold it
			if (selectionTextIn(card)) {
				return;
			}
			card.classList.toggle('reader-note-card-open');
		}));
		this.listDisposables.add(addDisposableListener(card, EventType.CONTEXT_MENU, e => {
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