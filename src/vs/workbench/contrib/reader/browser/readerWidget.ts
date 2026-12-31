/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, hide, show } from '../../../../base/browser/dom.js';
import './media/reader.css'; // the look of the whole card (the document view, the notes list, the docked chat)
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService } from '../../quickNotes/browser/quickNotesConversionService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { ReaderDocumentView, IReaderSelectionContext } from './readerDocumentView.js';
import { ReaderNotesView } from './readerNotesView.js';
import { ReaderChatHost } from './readerChatHost.js';
import { ReaderTts, ReaderAudioPlayer } from './readerTts.js';
import { IReaderReading, readerReadings } from './readerReadings.js';
import { IReaderCardValue, IReaderAudioClip, IReaderCardSettings, readerKindForFileName, makeNoteTitle } from '../common/reader.js';

import { IReaderMenuHost } from './readerContextMenu.js';
import type { IReaderNoteEntry } from '../common/readerNotes.js';

/** The Reader selection menu, registered in the workbench (see reader.contribution.ts). */
export const IReaderContextMenuService = createDecorator<IReaderContextMenuService>('readerContextMenuService');

export interface IReaderContextMenuService {
	readonly _serviceBrand: undefined;
	show(context: IReaderSelectionContext, host: IReaderMenuHost, x: number, y: number): void;
	/** Appends a chat answer to one note (B6); resolves to the note's ticket id. */
	addAnswerToNote?(selectedText: string, answer: string, host: IReaderMenuHost): Promise<string | undefined>;
	/** The note list of one ticket (a driven check can call it). */
	listNotes?(host: IReaderMenuHost): Promise<IReaderNoteEntry[]>;
}

/**
 * UI-178 Reader: the whole card body — a toolbar (Import, file select), the document on the left
 * (about 58%) and on the right (about 42%) the notes of this ticket (Note child tickets) above the
 * Agent Central chat. Everything it produces (notes, tickets, audio) stays under the current ticket.
 *
 * Layout (A5): the card keeps a fixed height; the document, the notes list and the chat each
 * scroll inside their own box. Theme (B9): the toolbar controls use the workbench theme colors so
 * they are readable in both dark and light themes. Cleanup (B10): switching a document or closing
 * the card disposes the old listeners, document view and chat.
 */

export interface IReaderWidgetOptions {
	/** The ticket folder this Reader belongs to. */
	readonly ticketFolder: URI;
	/** The workspace root of the ticket (may be undefined while loading). */
	readonly workspaceRoot?: URI;
	/** Saves the card value (selected file, page, zoom, audio clips). */
	readonly onSave: (value: IReaderCardValue) => void;
	/** The services this widget needs. */
	readonly instantiationService: IInstantiationService;
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	readonly workspacesExplorerService: IWorkspacesExplorerService;
	readonly credentialService: IAgentCredentialService;
	readonly conversionService: IQuickNotesConversionService;
	readonly logService: ILogService;
	readonly themeService: IThemeService;
	/** The system file dialog used by Import (the ticket page passes its own). */
	readonly fileDialogService: IFileDialogService;
	/**
	 * DEMOW-0159: the card's own settings ("Component settings..."): the speech model and the voice Read aloud uses and
	 * the ticket type Make ticket creates. A card without settings keeps the defaults (the Settings Speech Model, the
	 * model's default voice, the task type), so an older card works as before.
	 */
	readonly settings?: IReaderCardSettings;
}

/** The workbench theme colours the Reader card controls use (B9: readable in dark AND light). */
const READER_THEME = {
	dropdownBackground: 'var(--vscode-dropdown-background)',
	dropdownForeground: 'var(--vscode-dropdown-foreground)',
	dropdownBorder: 'var(--vscode-dropdown-border)',
	buttonSecondaryBackground: 'var(--vscode-button-secondaryBackground)',
	buttonSecondaryForeground: 'var(--vscode-button-secondaryForeground)',
	labelForeground: 'var(--vscode-descriptionForeground)',
	panelBorder: 'var(--vscode-panel-border)',
	editorBackground: 'var(--vscode-editor-background)'
};

/** DEMOW-0136: the card width (in pixels) below which the two columns no longer fit side by side and
 *  the card stacks them one above the other. Two columns need the document at least 200px wide plus
 *  the 10px gap plus the 260px the notes list and the chat keep: 470px. */
const READER_STACK_BELOW_WIDTH = 470;

/* DEMOW-0142 (fix 2 + DEMOW-0146 + DEMOW-0159): a Read aloud saves the card value and a save can re-draw the
 * ticket page, whose scroll can jump away on its own. The card therefore keeps the place the page stood at for a
 * short moment after a save and puts the page back ONLY when the jump was not made by the user: a scroll right
 * after a wheel / touch / key step is the user's own and stands where the user put it (the kept place follows the
 * card), a jump with no such step right before it is a re-draw and goes back to the kept place. So scrolling works
 * right away after opening the ticket, while the PDF changes its page and after pressing Read aloud, and the page
 * never shakes between two places on the way to the top. */
const READER_PAGE_KEEP_MS = 2_000;
/** DEMOW-0159 (the scroll-to-top fix): a scroll of the page within this many ms of a wheel / touch / key event is
 *  the user's own scroll: the ticket stands where the user put it and is never pulled back. A wheel over the PDF
 *  changes its page and saves the card between two wheel steps; without this mark every such step was taken for a
 *  re-draw jump and pulled back, so the page shook between two places and never reached the top. */
const READER_USER_SCROLL_MS = 400;
/** DEMOW-0159 (the scroll-to-top fix): the page moving LESS than this many pixels in one scroll event is a scroll
 * of the user (a wheel step, a scrollbar drag, a middle-button auto-scroll); a re-draw after a card save jumps by
 * hundreds of pixels, and only such a jump goes back to the kept place. */
const READER_USER_SCROLL_PX = 200;

/** DEMOW-0147: the Reader cards on the pages of this window, by card id. A voice can be ready after the page drew
 * itself again; its clip then goes to the card that is on the page now, not to the one that was thrown away. */
const readerCardsOnPage = new Map<string, ReaderWidget>();

/* DEMOW-0150 (the chat fix): the card is a FIXED height (740px, media/reader.css) in BOTH layouts and the boxes share
 * it by themselves: the read aloud box a fixed height when the card has recordings (hidden when it has none), the
 * chat a fixed 372px (its header 40 + the messages at least 80 + the whole input area with the Send button and the
 * model picker), and the notes box the rest. So the input box, the Send button and the model picker are always inside
 * the card, the messages keep at least 80px, the note detail shows at least six body lines with its buttons visible,
 * and the card height never changes with the number of recordings or with a note opened or closed. No heights are
 * measured or set in pixels here any more; the card only toggles the layout classes (reader-stacked, reader-has-clips). */

export class ReaderWidget extends Disposable {


	private readonly element: HTMLElement;
	private readonly leftPane: HTMLElement;
	private readonly rightPane: HTMLElement;
	private readonly notesHost: HTMLElement;
	private readonly chatHost: HTMLElement;
	private readonly audioHost: HTMLElement;
	private readonly fileSelect: HTMLSelectElement;
	/** DEMOW-0159 (item 1): the cross button right of the File dropdown that removes the selected file. */
	private readonly removeFileBtn: HTMLButtonElement;
	private readonly documentView: ReaderDocumentView;
	private readonly notesView: ReaderNotesView;
	private readonly chatHostWidget: ReaderChatHost;
	private readonly tts: ReaderTts;
	private readonly options: IReaderWidgetOptions;

	private value: IReaderCardValue;
	/** DEMOW-0159: the card's own settings (its speech model, voice and Make ticket type); defaults when unset. */
	private settings: IReaderCardSettings;
	private knownFiles: Array<{ name: string; kind: string }> = [];
	/** The read aloud players shown in the card (B4), rebuilt when the clips change. */
	private audioPlayers: ReaderAudioPlayer[] = [];
	/** The listeners of the rows drawn by the LAST renderAudioClips (B10); cleared before a new render. */
	private readonly audioDisposables = new DisposableStore();
	/** DEMOW-0147: which card this is (the ticket and the card's field on it): its living readings are found by it. */
	private readonly cardId: string;
	/** The editor this card was built in when that is not the ticket's own page (a ticket shown inside a workflow). */
	private readonly hostEditor: EditorInput | undefined;
	/** DEMOW-0142 (fix 2) + DEMOW-0159: the place of the card before the last card-value save re-drew the page
	 * (the page scroll and how far the card top is above the top edge, negative below it) and the time the place
	 * was saved (it is kept for READER_PAGE_KEEP_MS after it; a scroll right after a wheel / touch / key step is
	 * the user's own and moves this place with the card). */
	private keepScrollPlace: { top: number; card?: string; into?: number } | undefined;
	private keepScrollSavedAt = 0;
	/** DEMOW-0159 (the scroll-to-top fix): the time of the last wheel / touch / key step of the user, so a scroll
	 *  event right after one is known to be the user's own and is never pulled back. */
	private lastUserScrollAt = 0;

	constructor(parent: HTMLElement, options: IReaderWidgetOptions, value: IReaderCardValue = {}) {
		super();
		this.options = options;
		this.settings = options.settings ?? {};
		this.cardId = `${options.ticketFolder.toString()}#${parent.closest('[data-field-key]')?.getAttribute('data-field-key') ?? ''}`;
		this.hostEditor = this.isTicketPageShown() ? undefined : options.instantiationService.invokeFunction(accessor => accessor.get(IEditorService).activeEditor);
		readerCardsOnPage.set(this.cardId, this);
		// a value saved by an older version can carry the clip that was to start by itself: nothing starts from a value
		this.value = this.withLivingReadings({ ...value, autoplayClip: undefined });

		this.element = append(parent, $('div.reader-widget'));
		// A5: a fixed height (the design suggests 560px); a long document scrolls inside the card
		// instead of stretching it (the mount host gives no height of its own). The fixed height,
		// the two columns and the theme colours live in media/reader.css (B9).

		// --- toolbar row: file select + Import (B9: theme colors live in media/reader.css) ---
		const toolbar = append(this.element, $('div.reader-toolbar'));

		const fileLabel = append(toolbar, $('span.reader-toolbar-label', undefined, 'File:'));
		fileLabel.style.color = READER_THEME.labelForeground;

		this.fileSelect = append(toolbar, $('select.reader-file-select') as HTMLSelectElement);
		this.fileSelect.style.minWidth = '180px';
		// B9: theme colours, readable in dark and light themes (no hard-coded white)
		this.fileSelect.style.background = READER_THEME.dropdownBackground;
		this.fileSelect.style.color = READER_THEME.dropdownForeground;
		this.fileSelect.style.border = `1px solid ${READER_THEME.dropdownBorder}`;
		this._register(addDisposableListener(this.fileSelect, EventType.CHANGE, () => {
			const name = this.fileSelect.value;
			const found = this.knownFiles.find(f => f.name === name);
			if (found) {
				void this.openFile(found.name);
			}
		}));

		// DEMOW-0159 (item 1): the cross right of the File dropdown removes the file that is shown now. It is
		// hidden while the card has no file (nothing to remove); its look lives in media/reader.css.
		this.removeFileBtn = append(toolbar, $('button.reader-file-remove', { type: 'button', title: 'Remove this file', 'aria-label': 'Remove this file' }) as HTMLButtonElement);
		const removeIcon = append(this.removeFileBtn, $('span'));
		removeIcon.className = ThemeIcon.asClassName(Codicon.close);
		hide(this.removeFileBtn);
		this._register(addDisposableListener(this.removeFileBtn, EventType.CLICK, () => { void this.removeSelectedFile(); }));

		const importBtn = append(toolbar, $('button.reader-import-btn', { type: 'button', title: 'Import a PDF, Markdown (.md) or text (.txt) file' }));
		const importIcon = append(importBtn, $('span'));
		importIcon.className = ThemeIcon.asClassName(Codicon.add);
		append(importBtn, $('span.reader-import-label', undefined, 'Import'));
		// B9: theme colours for the Import button too
		importBtn.style.background = READER_THEME.buttonSecondaryBackground;
		importBtn.style.color = READER_THEME.buttonSecondaryForeground;
		this._register(addDisposableListener(importBtn, EventType.CLICK, () => { void this.importDocument(); }));

		// DEMOW-0147 (the autoplay fix): a press or a key on the card is a real user action on it, so the place the
		// card stands at is remembered now: a jump of the page that follows (a save of the card, the Note child ticket
		// of a reading) puts the card back where the user left it. The listener is passive (capture, no preventDefault):
		// nothing the user does changes, and no sound is started by a press alone.
		this._register(addDisposableListener(this.element, EventType.KEY_DOWN, () => { this.rememberCardPlace(); }, true));

		// --- two columns ---
		const columns = append(this.element, $('div.reader-columns'));

		this.leftPane = append(columns, $('div.reader-left'));
		this.leftPane.style.border = `1px solid ${READER_THEME.panelBorder}`;
		this.leftPane.style.background = READER_THEME.editorBackground;

		this.rightPane = append(columns, $('div.reader-right'));

		// B4: the read aloud clips (audio + text) sit above the notes, in their own scroll box. DEMOW-0150 (the chat fix):
		// the box keeps a FIXED height (media/reader.css) once the card has a recording and is hidden when it has none,
		// so the card height never changes with the number of readings and the chat keeps its whole input area.
		this.audioHost = append(this.rightPane, $('div.reader-audio-host'));

		this.notesHost = append(this.rightPane, $('div.reader-notes-host'));
		this.notesHost.style.border = `1px solid ${READER_THEME.panelBorder}`;
		this.notesHost.style.background = READER_THEME.editorBackground;
		// DEMOW-0150 (the chat fix): the notes box takes the room the fixed-height read aloud box and chat leave of the
		// card's fixed height (`flex: 1 1 auto`, `min-height: 0` in media/reader.css). The view fills the box, the box
		// clips what does not fit (`overflow: hidden`); the note detail is laid over the box (`position: absolute`,
		// media/reader.css), so a note that is open covers the list instead of pushing the chat and the read aloud box
		// out of the card, and "Back to list" gives the room back to the list.
		this.notesHost.style.display = 'flex';
		this.notesHost.style.flexDirection = 'column';
		// the `position: relative` of the box (the note detail is laid over it) is in media/reader.css;
		// the detail fills THIS box only in both layouts, so it never covers the document or the read
		// aloud box (DEMOW-0150: the play buttons stay visible and clickable while a note is open)
		this.notesHost.style.minWidth = '0';
		this.notesHost.style.overflow = 'hidden';

		// DEMOW-0150 (the chat fix): the chat keeps a fixed height with its whole input area and its messages at least
		// 80px (`.reader-chat-host` in media/reader.css), so the input box, the Send button and the model picker are
		// never pushed past the bottom of the card, also when the card has recordings.
		this.chatHost = append(this.rightPane, $('div.reader-chat-host'));
		this.chatHost.style.border = `1px solid ${READER_THEME.panelBorder}`;

		// --- the parts ---
		this.documentView = new ReaderDocumentView(this.leftPane, {
			fileService: options.fileService,
			onStateChange: state => this.updateValue(state),
			onContextMenu: (ctx, x, y) => this.onSelectionMenu(ctx, x, y)
		});
		this.notesView = new ReaderNotesView(this.notesHost, {
			ticketFolder: options.ticketFolder,
			fileService: options.fileService,
			// DEMOW-0150: the detail fills the notes box (the CSS `inset: 0`), so no pixel height is measured or set
			detailHeight: undefined,
			onSelect: (note, page) => this.onNoteSelected(note, page),
			// DEMOW-0128 item 3: the "Open note" button opens the note's own ticket page in the editor
			onOpenNote: note => this.openTicketPage(note.uri, note.title),
			onContextMenu: (ctx, x, y) => this.onSelectionMenu(ctx, x, y) // B8: the same menu in the note detail
		});
		this.chatHostWidget = new ReaderChatHost(this.chatHost, {
			ticketFolder: options.ticketFolder,
			instantiationService: options.instantiationService,
			// DEMOW-0159 (items 3 and 4): this card keeps ONE chat conversation under its own key
			key: this.cardId,
			onContextMenu: (ctx, x, y) => this.onSelectionMenu(ctx, x, y)
		});
		this.tts = new ReaderTts({
			credentialService: options.credentialService,
			fileService: options.fileService,
			notificationService: options.notificationService,
			conversionService: options.conversionService,
			ticketFolder: options.ticketFolder,
			card: this.cardId,
			// DEMOW-0159: the card's own settings are read at every Read aloud (its speech model and voice win when set)
			getSettings: () => this.settings,
			// DEMOW-0142 (fix 3): the card decides whether this message is the same one it already showed, so the
			// same text can notice a DIFFERENT message again (no speech model first, a model error after setting one)
			// and never shows the same one twice (the row below carries it once, the box above would repeat it).
			onClipSaved: (clip, reading) => { this.addAudioClip(clip, reading); },
			// DEMOW-0142 (round 2): the start facts of a reading go to the same log as the card's row-draw lines
			log: line => this.options.logService.info(line),
			// B4 / B5: the read aloud Note child ticket shows up right away and its folder is stored on the
			// clip, so a re-opened card can still open the note this reading aloud made (DEMOW-0123)
			onNoteMade: clip => {
				this.replaceAudioClip(clip);
				void (readerCardsOnPage.get(this.cardId) ?? this).notesView.refresh();
			}
		});

		// DEMOW-0136: the card follows the width of its own box, not of the window. A card narrower than
		// READER_STACK_BELOW_WIDTH cannot hold two columns side by side (the document would be a thin
		// strip), so it stacks them one above the other; a wider card goes back to the two columns of the
		// design sketch. The class is set before the first paint, so a card that opens narrow never shows
		// the squeezed two-column layout for a moment.
		const applyStackLayout = (width: number) => {
			this.element.classList.toggle('reader-stacked', width > 0 && width < READER_STACK_BELOW_WIDTH);
		};
		applyStackLayout(this.element.clientWidth);
		const layoutObserver = typeof mainWindow.ResizeObserver === 'function'
			? new mainWindow.ResizeObserver(entries => {
				const width = entries[entries.length - 1]?.contentRect.width ?? this.element.clientWidth;
				applyStackLayout(width);
			})
			: undefined;
		layoutObserver?.observe(this.element);
		this._register(toDisposable(() => layoutObserver?.disconnect()));

		// DEMOW-0142 (fix 2): a Read aloud saves the card value and the save re-draws the ticket page, whose
		// scroll would jump to the bottom (the chat input). While the card is on the page and the page was drawn
		// anew within READER_PAGE_KEEP_MS, a scroll of the page (a jump of the re-draw, a focus of the docked
		// chat) puts the card back to the place it stood at, so the reading document and the new playback row
		// stay on screen. The place follows the user's own scrolling, so it is never fought with.
		this._register(addDisposableListener(mainWindow, 'scroll', () => { this.onCardPageScroll(); }, true));
		// DEMOW-0159 (the scroll-to-top fix): a wheel / touch / key step is the user's own scroll: it is marked
		// here (capture, passive: nothing of the user changes) so the scroll event it causes is never pulled
		// back, also while the PDF changes its page and the card saves between two wheel steps.
		for (const evt of ['wheel', 'touchmove', 'keydown']) {
			this._register(addDisposableListener(mainWindow, evt, () => { this.lastUserScrollAt = Date.now(); }, true));
		}

		// DEMOW-0147: the rows are there at once, before the files are read: a reading that plays while the page draws
		// itself again gets its row and its pause button back without a wait
		this.renderAudioClips();
		void this.refreshFiles();
	}

	/** DEMOW-0142 (fix 2) + DEMOW-0159 (the scroll-to-top fix): a scroll of the page happened. The scroll is the
	 * user's own when a wheel / touch / key step came right before it OR when the page moved only a little in this
	 * event (a wheel step, a scrollbar drag, a middle-button auto-scroll): the ticket stands where the user put it
	 * and the kept place follows the card, so the user can scroll right away after opening the ticket, while the
	 * PDF changes its page, after pressing Read aloud and while typing. A jump that was neither of these (a re-draw
	 * after a card save, a focus of the docked chat, the page moving far in one step) is not the user's: the page
	 * goes back to the kept place, the place the card stood at when the value was saved. */
	private onCardPageScroll(): void {
		const place = this.keepScrollPlace;
		if (!place || Date.now() - this.keepScrollSavedAt > READER_PAGE_KEEP_MS) {
			return; // no place kept (the card just opened) or the keep window is over: the scroll stands as it is
		}
		const page = this.element.closest('.entity-detail-editor');
		if (!(page instanceof mainWindow.HTMLElement)) {
			return; // the card is not on a ticket page (a test or another host): nothing to hold
		}
		const r = this.element.getBoundingClientRect();
		const edge = page.getBoundingClientRect().top;
		const to = page.scrollTop + (r.top - edge) + (place.into ?? 0);
		const moved = Math.abs(page.scrollTop - to);
		if (moved <= 1) {
			return; // the card is at the kept place: nothing to do
		}
		if (Date.now() - this.lastUserScrollAt < READER_USER_SCROLL_MS || moved < READER_USER_SCROLL_PX) {
			// the user's own scroll (a wheel / touch / key step right before this event, or the page moved only a
			// little in it: a scrollbar drag, a middle-button auto-scroll): the ticket stays where the user put it,
			// never pulled back; the kept place follows so a re-draw later lands where they left it
			this.rememberCardPlace();
			return;
		}
		// a jump that was not made by the user: put the card back to the kept place - the same distance from the
		// top edge of the page (above it when the card is scrolled in) as when the place was kept
		page.scrollTop = to;
		// the card stands at the kept place again: hold it for the next re-draw (the browser clamps `to` when
		// the page is too short to scroll that far; the card then stands as high up as the page allows)
		this.rememberCardPlace();
	}

	/** DEMOW-0142 (fix 2): remembers where the card stands now (the page scroll and how far the card top is above
	 * the top edge of the page, negative when the card stands below it) and the time, so a jump of a re-draw
	 * within READER_PAGE_KEEP_MS lands the card back here. */
	private rememberCardPlace(): void {
		this.keepScrollPlace = this.placeOfCard();
		this.keepScrollSavedAt = Date.now();
	}

	/**
	 * DEMOW-0159 (fix 2): takes the settings a Component settings save wrote, WITHOUT drawing the card again: the
	 * document keeps its place, a half written chat message stays and a reading that plays is not stopped. The next
	 * Read aloud (its speech model, voice) and Make ticket (its ticket type) use the new settings; everything the
	 * card shows now stays as it is.
	 */
	updateSettings(settings: IReaderCardSettings): void {
		this.settings = settings;
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	override dispose(): void {
		// B10 / DEMOW-0132: closing the ticket page or switching the card away takes EVERYTHING this card
		// built with it. The order matters: the audio players first (they hold their own DOM and audio
		// element), then the chat (it hides its widget and disposes the listeners of the docked host),
		// then the notes list (the row and detail listeners of the last refresh), then the document view
		// (the listeners of the document open now, the open PDF pages and their scroll / mouse listeners),
		// and finally this class's own listeners (the file select and the Import button). super.dispose()
		// releases those last ones, so reopening the same ticket builds one card again and nothing of the
		// old one is left on the page.
		// DEMOW-0147: the page throws the card away also when it only draws itself again. Then its readings go on
		// and the next card shows them; when the user left the page, they end here.
		const shown = this.isTicketPageShown();
		this.clearAudioRows(shown);
		if (!shown) {
			readerReadings.leave(this.cardId);
		}
		if (readerCardsOnPage.get(this.cardId) === this) {
			readerCardsOnPage.delete(this.cardId);
		}
		this.chatHostWidget.dispose();
		this.notesView.dispose();
		this.documentView.dispose();
		this.tts.dispose();
		super.dispose();
	}

	/** DEMOW-0147: true while the page of this ticket is on screen. A closed ticket, another tab or another ticket in the
	 * same place is not: the editor service names the new editor before the old page is taken down. */
	private isTicketPageShown(): boolean {
		try {
			return this.options.instantiationService.invokeFunction(accessor => accessor.get(IEditorService).visibleEditors)
				.some(e => (!!this.hostEditor && e === this.hostEditor) || (e instanceof EntityDetailEditorInput && isEqual(e.entityUri, this.options.ticketFolder)));
		} catch {
			return false; // the window closes
		}
	}

	/** DEMOW-0147: the value a page is drawn from can be a moment older than a reading that plays: its clip (and the
	 * note of it) is put in, so the reading has its row and the next save keeps it. A clip that was in the saved value
	 * before and is missing now was taken off the card by somebody: it stays off. */
	private withLivingReadings(value: IReaderCardValue): IReaderCardValue {
		const clips = [...(value.audioClips ?? [])];
		for (const reading of readerReadings.ofCard(this.cardId)) {
			const clip = reading.clip;
			if (clip) {
				const at = clips.findIndex(c => c.fileName === clip.fileName && c.text === clip.text);
				if (at >= 0) {
					reading.saved = true;
					if (clip.noteTicket && !clips[at].noteTicket) {
						clips[at] = clip;
					}
				} else if (!reading.saved) {
					clips.push(clip);
				}
			}
		}
		return clips.length ? { ...value, audioClips: clips } : value;
	}

	/** Lists the readable files in the ticket's attachments/ and shows the saved one (or the first). `preferred` is the
	 * file the card should show when it is called after a change (DEMOW-0159 item 1: after a remove the file that is
	 * shown next is the one the card had before, and when that one is gone the first file that is left). */
	private async refreshFiles(preferred?: string): Promise<void> {
		const dir = URI.joinPath(this.options.ticketFolder, 'attachments');
		this.knownFiles = [];
		try {
			if (await this.options.fileService.exists(dir)) {
				const resolved = await this.options.fileService.resolve(dir);
				this.knownFiles = (resolved.children ?? [])
					.filter(c => !c.isDirectory)
					.map(c => ({ name: c.name, kind: readerKindForFileName(c.name) }))
					.filter(f => f.kind !== 'unknown')
					.sort((a, b) => a.name.localeCompare(b.name));
			}
		} catch (err) {
			this.options.logService.warn(`[Reader] Could not list attachments: ${String(err)}`);
		}
		clearNode(this.fileSelect);
		// DEMOW-0159 (item 1): the cross is only shown when the card HAS a file to remove.
		if (this.knownFiles.length === 0) {
			hide(this.removeFileBtn);
			const option = append(this.fileSelect, $('option', undefined, 'No file yet - use Import')) as HTMLOptionElement;
			option.value = '';
			this.documentView.showEmpty('No document yet. Use Import to add a PDF, Markdown (.md) or text (.txt) file.');
		} else {
			show(this.removeFileBtn);
			for (const f of this.knownFiles) {
				const option = append(this.fileSelect, $('option', undefined, f.name)) as HTMLOptionElement;
				option.value = f.name;
			}
			const saved = this.value.fileName && this.knownFiles.some(f => f.name === this.value.fileName) ? this.value.fileName : this.knownFiles[0].name;
			const shown = preferred && this.knownFiles.some(f => f.name === preferred) ? preferred : saved;
			this.fileSelect.value = shown;
			await this.openFile(shown);
		}
		void this.notesView.refresh();
	}

	/** The Import button: system file dialog, copy into attachments/, open the chosen file. */
	private async importDocument(): Promise<void> {
		try {
			const start = this.options.workspaceRoot ?? this.options.ticketFolder;
			const picked = await this.options.fileDialogService.showOpenDialog({
				title: 'Import a reading document',
				filters: [
					{ name: 'Documents', extensions: ['pdf', 'md', 'markdown', 'txt'] }
				],
				canSelectFiles: true,
				canSelectFolders: false,
				canSelectMany: false,
				defaultUri: start,
				openLabel: 'Import'
			});
			if (!picked || picked.length === 0) {
				return;
			}
			const uri = picked[0];
			const name = uri.path.split('/').pop() ?? 'document.txt';
			const kind = readerKindForFileName(name);
			if (kind === 'unknown') {
				this.options.notificationService.info('Only PDF, Markdown (.md) and text (.txt) files can be read here.');
				return;
			}
			const data = await this.options.fileService.readFile(uri);
			const dir = URI.joinPath(this.options.ticketFolder, 'attachments');
			await withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
				if (!(await this.options.fileService.exists(dir))) {
					await this.options.fileService.createFolder(dir);
				}
				await this.options.fileService.writeFile(URI.joinPath(dir, name), data.value);
			});
			const existing = this.knownFiles.findIndex(f => f.name === name);
			if (existing >= 0) {
				this.knownFiles[existing] = { name, kind };
			} else {
				this.knownFiles.push({ name, kind });
			}
			// re-list the select and open the imported file
			await this.refreshFiles();
			this.fileSelect.value = name;
			await this.openFile(name);
		} catch (err) {
			this.options.notificationService.error(`Could not import the file. Original error: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/**
	 * DEMOW-0159 (item 1): the cross next to the File dropdown takes the file that is shown now out of THIS ticket.
	 * The workbench asks first (Remove "b.md" from this ticket?); on Yes the copy in the ticket's attachments/ is moved
	 * to the system trash, the dropdown lists the files that are left and shows the first of them; with no file left
	 * the card goes back to its empty look. The notes and the recordings of the card stay and the file the user
	 * imported from their own computer is not touched. Cancel changes nothing at all; when the file cannot be removed
	 * a plain sentence is shown first and the original error after it.
	 */
	private async removeSelectedFile(): Promise<void> {
		const name = this.fileSelect.value;
		if (!name) {
			return; // the card has no file: nothing to remove
		}
		let confirmed = false;
		try {
			confirmed = await this.options.instantiationService.invokeFunction(async accessor => {
				const dialogs = accessor.get(IDialogService);
				const result = await dialogs.confirm({ message: `Remove "${name}" from this ticket?` });
				return result.confirmed;
			});
		} catch (err) {
			this.options.notificationService.error(`Could not ask about removing the file. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return;
		}
		if (!confirmed) {
			return; // Cancel: nothing changes
		}
		try {
			const uri = URI.joinPath(this.options.ticketFolder, 'attachments', name);
			const remove = async (useTrash: boolean) => withTicketAttachmentChange(this.options.fileService, this.options.ticketFolder, 'User', async () => {
				if (await this.options.fileService.exists(uri)) {
					// useTrash: the file goes to the system trash, it is not thrown away for good
					await this.options.fileService.del(uri, { useTrash });
				}
			});
			try {
				await remove(true);
			} catch (err) {
				// A file system whose provider cannot move a file to the trash cannot take it with useTrash; the file is
				// then only deleted, so the card still works there (the trash is the normal path above).
				this.options.logService.warn(`[Reader] Could not remove "${name}" to the trash, it is deleted instead: ${String(err)}`);
				await remove(false);
			}
		} catch (err) {
			this.options.notificationService.error(`Could not remove the file. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return; // the file stays where it was and the card does not change
		}
		this.knownFiles = this.knownFiles.filter(f => f.name !== name);
		const kept = this.knownFiles.length ? (this.value.fileName ?? this.knownFiles[0].name) : undefined;
		await this.refreshFiles(kept);
		if (this.knownFiles.length === 0) {
			// the last file went: the card is back to its empty look (the notes and the recordings stay)
			this.updateValue({ fileName: undefined, kind: undefined, filePath: undefined });
		}
	}

	/** Opens one file in the document view (B10: the old view content is cleared by open itself). The
	 *  saved PDF page and zoom are passed on, so reopening a file goes back to where the reader left
	 *  off (DEMOW-0126 item 4). */
	private async openFile(name: string): Promise<void> {
		const kind = readerKindForFileName(name);
		const uri = URI.joinPath(this.options.ticketFolder, 'attachments', name);
		this.updateValue({ fileName: name, kind, filePath: uri.toString() });
		await this.documentView.open(uri, name, { page: this.value.page, zoom: this.value.zoom });
	}

	/** The right-click menu of a selection (Ask AI / Make note / Read aloud / Make ticket...). */
	private onSelectionMenu(ctx: IReaderSelectionContext, x: number, y: number): void {
		this.options.instantiationService.invokeFunction(accessor => {
			const menu = accessor.get(IReaderContextMenuService);
			menu.show(ctx, {
				ticketFolder: this.options.ticketFolder,
				fileService: this.options.fileService,
				chatHost: this.chatHostWidget,
				tts: this.tts,
				refreshNotes: () => { void this.notesView.refresh(); }, // B5: refresh right after Make note
				latestChatAnswer: () => this.chatHostWidget.latestAnswer(), // B6: Add to note uses the latest answer
				// DEMOW-0159: Make ticket creates the type the card's settings picked (task by default)
				makeTicketType: () => this.settings.makeTicketType
			}, x, y);
		});
	}

	private onNoteSelected(note: { title: string; excerpt?: string }, page?: number): void {
		if (page && page > 0) {
			this.documentView.scrollToPage?.(page);
		}
	}

	/**
	 * DEMOW-0128 item 3: opens one ticket's own page in the editor (the same input the notification's Open button
	 * uses), so a note in the list can be opened and not only selected in the tree.
	 */
	private openTicketPage(folder: URI, name?: string): void {
		const label = (name ?? '').trim() || folder.path.split('/').pop() || 'Ticket';
		this.options.instantiationService.invokeFunction(accessor => {
			const editorService = accessor.get(IEditorService);
			void editorService.openEditor(new EntityDetailEditorInput(folder, label), { pinned: true });
		});
	}

	private addAudioClip(clip: IReaderAudioClip, reading?: IReaderReading): void {
		const thrownAway = this._store.isDisposed;
		const now = thrownAway ? readerCardsOnPage.get(this.cardId) : undefined;
		if (now) {
			now.addAudioClip(clip, reading); // the page drew itself again while the voice was made
			return;
		}
		if (reading) {
			// DEMOW-0142 (fix 1) + DEMOW-0147: only the reading of a real Read aloud click starts by itself, once; every
			// saved row waits for a press (see renderAudioClips)
			reading.clip = clip;
			if (thrownAway) {
				if (reading.wantsPlay) {
					readerReadings.park(reading); // the next card comes in a moment
				} else {
					readerReadings.release(reading); // the user left the ticket
				}
			}
		}
		const existing = this.value.audioClips ?? [];
		// DEMOW-0142 (round 2, fix 5): only a MESSAGE row (a hint or a failure) has no audio file. A real reading
		// carries its fileName from the first save, and must never be replaced by the next reading of the same
		// text because its Note child ticket is a few seconds late - that dedup swallowed the second and third
		// reading of one and the same selection (the row was drawn, then gone, and never started).
		const isMessage = (c: IReaderAudioClip): boolean => !c.fileName;
		// DEMOW-0142 (fix 3): a message row (a hint or a failure, no note ticket) whose text is ALREADY on the
		// card and carries the SAME message is not stored again: the same selection clicked again neither adds a
		// second row nor re-notices it. A DIFFERENT message for the same text replaces the row of that text (so
		// the new error is seen), and a real reading (with a file) is always a new row.
		if (clip.fallbackReason) {
			const same = existing.findIndex(c => isMessage(c) && c.text === clip.text);
			if (same >= 0 && existing[same].fallbackReason === clip.fallbackReason) {
				return; // this message is already on the card: nothing to add, nothing to notice again
			}
		}
		// DEMOW-0142: a message row (a "no speech model" hint or a failure) of this text replaces the last message
		// row instead of stacking another one, so the card keeps one hint / error row, not one per press. A real
		// reading (its clip has a file) is always added as a new row (DEMOW-0142 round 2, fix 5).
		const same = existing.findIndex(c => isMessage(c) && c.text === clip.text);
		const clips = same >= 0 && isMessage(clip) && !clip.noteTicket
			? [...existing.slice(0, same), clip, ...existing.slice(same + 1)]
			: [...existing, clip];
		this.updateValue({ audioClips: clips });
		this.renderAudioClips();
	}

	/**
	 * Updates the stored clip that belongs to a note the read aloud made (DEMOW-0123): the last clip with the
	 * same spoken text and no note yet is the one the note was made for. A clip already carrying a note is
	 * left alone, so re-rendering never adds a duplicate row.
	 */
	private replaceAudioClip(clip: IReaderAudioClip): void {
		const now = this._store.isDisposed ? readerCardsOnPage.get(this.cardId) : undefined;
		if (now) {
			now.replaceAudioClip(clip); // the page drew itself again while the note was made
			return;
		}
		for (const reading of readerReadings.ofCard(this.cardId)) {
			if (reading.clip?.fileName === clip.fileName && reading.clip.text === clip.text) {
				reading.clip = clip;
			}
		}
		const clips = [...(this.value.audioClips ?? [])];
		let index = -1;
		for (let i = clips.length - 1; i >= 0; i--) {
			const existing = clips[i];
			// DEMOW-0142 (round 2, fix 1): the note belongs to ONE reading, matched by fileName + text. Matching the
			// text alone made the note of the FIRST reading overwrite the row of the SECOND reading of the same
			// selection (both have no note yet), so the second clip lost its row and never started by itself.
			if (existing.text === clip.text && existing.fileName === clip.fileName && !!existing.fileName && !existing.noteTicket) {
				index = i; // the last clip of this reading that has no note yet
				break;
			}
		}
		if (index >= 0) {
			clips[index] = clip;
		} else if (!clips.some(c => c.noteTicket === clip.noteTicket)) {
			clips.push(clip);
		} else {
			return; // the card already has this note
		}
		this.updateValue({ audioClips: clips });
		this.renderAudioClips();
	}

	/** Takes the rows of the last draw away. `keep`: their living readings go on and the next rows show them. */
	private clearAudioRows(keep: boolean): void {
		const boxTop = this.audioHost.scrollTop;
		for (const player of this.audioPlayers) {
			if (keep && player.keepsReading) {
				player.takeAudio(boxTop);
			}
			player.dispose();
		}
		this.audioPlayers = [];
		// B10: the listeners of the rows live in this store, so the rows of a card do not stack listeners
		this.audioDisposables.clear();
	}

	/** B4: shows one playable row per audio clip (play / pause + the text it speaks). DEMOW-0147: a row whose clip has a
	 * living reading (it was just made, it plays, the user paused it) shows that reading and goes on with it; every
	 * other row is loaded ready for a press, so a card that only opens makes no sound. */
	private renderAudioClips(): void {
		if (this._store.isDisposed) {
			return; // this card is off the page: the next one draws the rows
		}
		let boxTop = this.audioPlayers.length ? this.audioHost.scrollTop : undefined;
		this.clearAudioRows(true);
		clearNode(this.audioHost);
		const clips = this.value.audioClips ?? [];
		// DEMOW-0150 (the chat fix): the card carries a class while it has recordings, so the stacked layout can put the
		// read aloud box in its own place (media/reader.css). The card height itself never changes with it.
		this.element.classList.toggle('reader-has-clips', clips.length > 0);
		if (!clips.length) {
			// DEMOW-0150 (the chat fix): with no recording the box is hidden, so it costs no room and the notes box
			// takes the whole rest of the column (media/reader.css).
			hide(this.audioHost);
			return;
		}
		show(this.audioHost);
		const title = append(this.audioHost, $('div.reader-audio-title', undefined, 'Read aloud'));
		title.style.fontSize = '11px';
		// DEMOW-0142 (fix 4): the message of a failed / hint row is written ONCE, in its own row (the status
		// line of it), wrapped so it is fully visible also when the window is narrow; no second box repeats it.
		let newRow: ReaderAudioPlayer | undefined;
		for (const clip of clips) {
			const player = new ReaderAudioPlayer(this.audioHost, clip, this.options.fileService, this.cardId);
			this.audioPlayers.push(player);
			const reading = clip.fileName ? readerReadings.find(this.cardId, clip) : undefined;
			// a fact written on the row: `autoplay` = it starts by itself, `carried` = it goes on with the sound of the
			// row before it, `ready` = it waits for a press
			const draw = !reading ? 'ready' : reading.loaded ? 'carried' : reading.wantsPlay ? 'autoplay' : 'ready';
			player.domNode.setAttribute('data-reader-audio-draw', draw);
			if (reading) {
				this.options.logService.info(`[Reader] row draw: ${clip.fileName} ${draw}`);
				boxTop ??= reading.boxTop;
				player.adoptAudio(reading.audio, reading);
			}
			if (draw === 'autoplay') {
				newRow = player;
			}
			void player.load(this.options.ticketFolder, draw === 'autoplay');
			// B4: the note this reading aloud made can be opened from the card, not only from the notes list
			this.addNoteButton(player);
		}
		// the box shows the row that starts now, else it stands where the user left it
		if (boxTop !== undefined) {
			this.audioHost.scrollTop = boxTop;
		}
		if (newRow) {
			const row = newRow.domNode.getBoundingClientRect(), box = this.audioHost.getBoundingClientRect();
			if (row.top < box.top || row.bottom > box.bottom) {
				this.audioHost.scrollTop += row.top - box.top;
			}
		}
	}

	/** B4: the "Open note" button of one clip row (only for a clip that carries its note ticket). */
	private addNoteButton(player: ReaderAudioPlayer): void {
		const clip = player.clipValue;
		if (!clip.noteTicket) {
			return;
		}
		const openBtn = append(player.domNode, $('button.reader-audio-note', { type: 'button', title: 'Open the note this reading aloud made' }));
		const icon = append(openBtn, $('span'));
		icon.className = ThemeIcon.asClassName(Codicon.note);
		append(openBtn, $('span.reader-audio-note-label', undefined, 'Open note'));
		const noteTicket = clip.noteTicket;
		this.audioDisposables.add(addDisposableListener(openBtn, EventType.CLICK, () => this.openTicketPage(URI.file(noteTicket), makeNoteTitle(clip.text))));
	}

	private updateValue(patch: Partial<IReaderCardValue>): void {
		this.value = { ...this.value, ...patch };
		// DEMOW-0147 (fix 2): remember where the card stands before this save re-draws the page, so the scroll fix
		// can put the card back; the place is held for READER_PAGE_KEEP_MS after the save.
		this.rememberCardPlace();
		this.options.onSave(this.value);
	}

	/** DEMOW-0142 (fix 2) + DEMOW-0159: the card at the top edge of the page and how far it is scrolled in (the
	 * card top ABOVE the top edge; negative when the card stands BELOW the top edge), the same shape the
	 * ticket page keeps for itself (pagePlace.ts); undefined when the card is not on a page it can be placed on. */
	private placeOfCard(): { top: number; card?: string; into?: number } | undefined {
		const page = this.element.closest('.entity-detail-editor');
		if (!(page instanceof mainWindow.HTMLElement)) {
			return undefined;
		}
		const edge = page.getBoundingClientRect().top;
		const r = this.element.getBoundingClientRect();
		return { top: page.scrollTop, card: 'reader-card', into: edge - r.top };
	}
}