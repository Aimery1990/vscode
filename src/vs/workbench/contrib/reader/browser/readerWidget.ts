/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, hide, show } from '../../../../base/browser/dom.js';
import './media/reader.css'; // the look of the whole card (the document view, the notes list, the docked chat)
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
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
// DEMOW-0159 card 6 (A): the protected-location check the program already has (Settings > Workspace Permissions)
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { IQuickNotesConversionService } from '../../quickNotes/browser/quickNotesConversionService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { ReaderDocumentView, IReaderSelectionContext } from './readerDocumentView.js';
import { openPdfDocument } from './media/pdfjsLoader.js';
import { ReaderNotesView } from './readerNotesView.js';
import { ReaderChatHost } from './readerChatHost.js';
import { makeReaderMaterialProvider, makeWebsiteMaterialProvider } from './readerMaterial.js';
import type { IReaderMaterialProvider } from '../../centeredChat/browser/readerMaterialEntry.js';
import { ReaderTts } from './readerTts.js';
import { IReaderReading, readerReadings } from './readerReadings.js';
import { IReaderCardValue, IReaderAudioClip, IReaderCardSettings, readerKindForFileName, readerWebsiteAddressOf, readerWebsiteLabel, readerWebsiteUrlIn, READER_DEFAULT_SPLIT, READER_MIN_LEFT_WIDTH, READER_MIN_RIGHT_WIDTH, READER_COLUMN_GAP, READER_ROW_GAP, READER_CHAT_HEIGHT, readerChatHeight, readerSplitOf } from '../common/reader.js';
// DEMOW-0159 card 8: the website in the left column (the program's own browser, placed in the card)
import { ReaderWebsiteView, type ReaderWebsiteAction } from './readerWebsiteView.js';

import { IReaderMenuHost } from './readerContextMenu.js';
import type { IPickedChatMessage } from '../../centeredChat/common/readerChatPick.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import type { IReaderNoteEntry } from '../common/readerNotes.js';
// DEMOW-0159 card 7: the sash the program already has (the line between the two columns of a card)
import { Orientation, Sash } from '../../../../base/browser/ui/sash/sash.js';

/** The Reader selection menu, registered in the workbench (see reader.contribution.ts). */
export const IReaderContextMenuService = createDecorator<IReaderContextMenuService>('readerContextMenuService');

export interface IReaderContextMenuService {
	readonly _serviceBrand: undefined;
	show(context: IReaderSelectionContext, host: IReaderMenuHost, x: number, y: number): void;
	/** Appends a chat answer to one note (B6); resolves to the note's ticket id. */
	addAnswerToNote?(selectedText: string, answer: string, host: IReaderMenuHost): Promise<string | undefined>;
	/** Card 10: one note of messages picked in the chat. False: it was not made, and the user was told why. */
	makeChatNote?(messages: readonly IPickedChatMessage[], from: { readonly fileName?: string; readonly page?: number }, host: Pick<IReaderMenuHost, 'ticketFolder' | 'refreshNotes'>): Promise<boolean>;
	/** Card 10: writes a changed note into its own ticket; throws when that does not work. */
	saveNote?(note: IReaderNoteEntry, title: string, description: string): Promise<void>;
	/** The note list of one ticket (a driven check can call it). */
	listNotes?(host: IReaderMenuHost): Promise<IReaderNoteEntry[]>;

	/**
	 * DEMOW-0159 card 8: one of the four actions of a selection WITHOUT a menu (the buttons above a website in the
	 * left column): the very same action the menu item of that name runs, with the same result.
	 */
	runAction?(action: ReaderWebsiteAction, context: IReaderSelectionContext, host: IReaderMenuHost): void;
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

/** DEMOW-0159 card 8: the value a WEBSITE stands under in the File dropdown (`website:<address>`); a file stands under
 *  its own name, so the two never mix. The dropdown shows the title of the page with its address (readerWebsiteLabel). */
const READER_WEBSITE_OPTION = 'website:';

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

/* DEMOW-0150 (the chat fix) + DEMOW-0159 (Notes cards): the card is a FIXED height (740px, media/reader.css) in BOTH
 * layouts and the boxes share it by themselves: the Notes box (the card column: note cards and voice cards in one
 * list) takes the room the chat leaves and the chat keeps a fixed 372px (its header 40 + the messages at least 80 +
 * the whole input area with the Send button and the model picker). So the input box, the Send button and the model
 * picker are always inside the card, the messages keep at least 80px, and the card height never changes with the
 * number of notes or cards or with a card expanded or folded. No heights are measured or set in pixels here any
 * more; the card only toggles the layout class (reader-stacked). */

export class ReaderWidget extends Disposable {


	private readonly element: HTMLElement;
	private readonly leftPane: HTMLElement;
	private readonly rightPane: HTMLElement;
	/** Card 10: the box of the two columns (the rows of a stacked card follow the height the chat needs). */
	private readonly columns: HTMLElement;
	/** DEMOW-0159 card 7: the draggable line between the two columns (the sash of the program's own one). */
	private readonly sash: Sash;
	/** DEMOW-0159 card 7: the share of the left column this card has (0 - 1); saved with the card value. */
	private splitFraction: number;
	/** DEMOW-0159 card 7: the width of the left column when a drag of the sash started (the drag moves it from there). */
	private splitDragLeft = 0;
	/** Card 10: the draggable line between the Notes box and the chat, and the share of the Notes box (unset: the default heights). */
	private readonly rowSash: Sash;
	private notesFraction: number | undefined;
	private rowDragHeight = 0;
	private readonly notesHost: HTMLElement;
	private readonly chatHost: HTMLElement;
	private readonly fileSelect: HTMLSelectElement;
	/** DEMOW-0159 (item 1): the cross button right of the File dropdown that removes the selected file. */
	private readonly removeFileBtn: HTMLButtonElement;
	private readonly documentView: ReaderDocumentView;
	/** DEMOW-0159 card 8: the website in the left column (the program's own browser); built the first time one is
	 *  shown, so a card that only reads files never builds it. */
	private websiteView: ReaderWebsiteView | undefined;
	/** DEMOW-0159 card 8: true while the left column shows a website instead of a file. */
	private websiteShown = false;
	private readonly notesView: ReaderNotesView;
	private readonly chatHostWidget: ReaderChatHost;
	private readonly tts: ReaderTts;
	private readonly options: IReaderWidgetOptions;

	private value: IReaderCardValue;
	/** DEMOW-0159: the card's own settings (its speech model, voice and Make ticket type); defaults when unset. */
	private settings: IReaderCardSettings;
	private knownFiles: Array<{ name: string; kind: string }> = [];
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
	/** DEMOW-0159 card 6 (A): the code of this ticket's workspace, read once for the protected-location check (undefined
	 *  until it is known, and undefined when the card has no workspace root to read it from). */
	private readerWorkspaceCode: string | undefined;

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
			if (name.startsWith(READER_WEBSITE_OPTION)) {
				// DEMOW-0159 card 8: a website in the list - picking it brings that page back in the left column
				void this.showWebsite(name.slice(READER_WEBSITE_OPTION.length));
				return;
			}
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

		// DEMOW-0159 card 8: the button right of Import that opens a website in the left column. Pressing it shows the
		// website part of the card: its address box (Back, Forward, Reload and the box itself), the four buttons for a
		// selected passage and the page, placed under them (browser/readerWebsiteView.ts). The address the user types
		// needs no https:// - one is added when it is missing.
		const websiteBtn = append(toolbar, $('button.reader-import-btn.reader-website-open', { type: 'button', title: 'Open a website in the left column' }));
		const websiteIcon = append(websiteBtn, $('span'));
		websiteIcon.className = ThemeIcon.asClassName(Codicon.globe);
		append(websiteBtn, $('span.reader-import-label', undefined, 'Open website'));
		websiteBtn.style.background = READER_THEME.buttonSecondaryBackground;
		websiteBtn.style.color = READER_THEME.buttonSecondaryForeground;
		this._register(addDisposableListener(websiteBtn, EventType.CLICK, () => { void this.showWebsite(); }));

		// DEMOW-0147 (the autoplay fix): a press or a key on the card is a real user action on it, so the place the
		// card stands at is remembered now: a jump of the page that follows (a save of the card, the Note child ticket
		// of a reading) puts the card back where the user left it. The listener is passive (capture, no preventDefault):
		// nothing the user does changes, and no sound is started by a press alone.
		this._register(addDisposableListener(this.element, EventType.KEY_DOWN, () => { this.rememberCardPlace(); }, true));

		// --- two columns ---
		const columns = this.columns = append(this.element, $('div.reader-columns'));

		this.leftPane = append(columns, $('div.reader-left'));
		this.leftPane.style.border = `1px solid ${READER_THEME.panelBorder}`;
		this.leftPane.style.background = READER_THEME.editorBackground;

		this.rightPane = append(columns, $('div.reader-right'));

		// --- DEMOW-0159 card 7: the sash between the two columns, so the user can change their width -------------
		// The sash is the one the program already has (base/browser/ui/sash): an invisible line between the two columns
		// with the col-resize cursor on hover that lights up in the theme's hover colour (media/sash.css, no colour of
		// its own). Dragging it left or right changes the width of the two columns while the drag runs; it stops at the
		// two least widths (200 px for the document, 260 px for the notes and the chat), so neither column ever
		// disappears. A double click goes back to the default split. Nothing here touches the parts of the card: the
		// reading that plays goes on, the chat keeps what the user typed and no text is picked up while dragging.
		// The card keeps its own share (this.splitFraction) and saves it with its value, so the split of a card survives
		// a re-open and a wider or narrower window keeps the same share. A card too narrow for two columns stacks them
		// one above the other and hides the sash (the `reader-stacked` class in media/reader.css).
		this.splitFraction = readerSplitOf(value.splitFraction) ?? READER_DEFAULT_SPLIT;
		this.sash = new Sash(columns, { getVerticalSashLeft: () => this.sashLeftOf() }, { orientation: Orientation.VERTICAL });
		this._register(this.sash);
		this._register(this.sash.onDidStart(() => {
			this.splitDragLeft = this.leftPane.getBoundingClientRect().width;
			this.element.classList.add('reader-sash-dragging'); // no text is picked up while the sash is dragged
		}));
		this._register(this.sash.onDidChange(e => { this.setSplitFromWidth(this.splitDragLeft + (e.currentX - e.startX)); }));
		this._register(this.sash.onDidEnd(() => {
			this.element.classList.remove('reader-sash-dragging');
			this.saveSplit(); // the share the user dragged to is saved once, at the end of the drag
		}));
		this._register(this.sash.onDidReset(() => {
			// a double click: this card goes back to the split it started with (the default share of the two columns)
			this.splitFraction = READER_DEFAULT_SPLIT;
			this.applySplitLayout(this.element.clientWidth);
			this.saveSplit();
		}));

		// DEMOW-0159 (Notes cards): the right column is TWO boxes: the Notes box on top (ONE column of small cards:
		// a note card per Note child ticket and a voice card per reading aloud clip, earliest on top) and the chat
		// below it. The separate "Read aloud" box is gone: its clips are voice cards in the Notes column.
		this.notesHost = append(this.rightPane, $('div.reader-notes-host'));
		this.notesHost.style.border = `1px solid ${READER_THEME.panelBorder}`;
		this.notesHost.style.background = READER_THEME.editorBackground;
		// DEMOW-0150 (the chat fix): the notes box takes the room the fixed-height chat leaves of the card's fixed
		// height (`flex: 1 1 auto`, `min-height: 0` in media/reader.css). The view fills the box and the card list
		// scrolls inside it, so the card height never changes with the number of notes or cards.
		this.notesHost.style.display = 'flex';
		this.notesHost.style.flexDirection = 'column';
		this.notesHost.style.minWidth = '0';
		this.notesHost.style.overflow = 'hidden';

		// DEMOW-0150 (the chat fix): the chat keeps a fixed height with its whole input area and its messages at least
		// 80px (`.reader-chat-host` in media/reader.css), so the input box, the Send button and the model picker are
		// never pushed past the bottom of the card, also when the card has recordings.
		this.chatHost = append(this.rightPane, $('div.reader-chat-host'));
		this.chatHost.style.border = `1px solid ${READER_THEME.panelBorder}`;

		// --- card 10: the sash between the Notes box and the chat (the same sash and look as between the columns) ---
		this.notesFraction = readerSplitOf(value.notesFraction);
		this.rowSash = this._register(new Sash(this.rightPane, { getHorizontalSashTop: () => this.chatHost.offsetTop - READER_ROW_GAP / 2 }, { orientation: Orientation.HORIZONTAL }));
		this._register(this.rowSash.onDidStart(() => {
			this.rowDragHeight = this.chatHost.offsetHeight;
			this.element.classList.add('reader-row-dragging');
		}));
		this._register(this.rowSash.onDidChange(e => {
			const room = this.rightPane.clientHeight - READER_ROW_GAP;
			this.notesFraction = Math.min(1, Math.max(0.001, 1 - (this.rowDragHeight - (e.currentY - e.startY)) / room));
			this.applyRowLayout();
			this.notesFraction = 1 - this.chatHost.offsetHeight / room; // (where it stopped, not where the mouse went)
		}));
		this._register(this.rowSash.onDidEnd(() => {
			this.element.classList.remove('reader-row-dragging');
			if (this.notesFraction !== undefined) {
				this.updateValue({ notesFraction: Math.round(this.notesFraction * 1000) / 1000 });
			}
		}));
		this._register(this.rowSash.onDidReset(() => {
			this.notesFraction = undefined;
			this.applyRowLayout();
			this.updateValue({ notesFraction: undefined });
		}));

		// --- the parts ---
		this.documentView = new ReaderDocumentView(this.leftPane, {
			fileService: options.fileService,
			onStateChange: state => this.updateValue(state),
			onContextMenu: (ctx, x, y) => this.onSelectionMenu(ctx, x, y)
		});
		this.notesView = new ReaderNotesView(this.notesHost, {
			ticketFolder: options.ticketFolder,
			fileService: options.fileService,
			// DEMOW-0159: the card this notes view belongs to (a living reading of a voice card is found by it)
			cardId: this.cardId,
			// DEMOW-0159 item 5: a card's Source button goes back to the source text in the document
			onSourceClick: source => this.onSourceClick(source),
			log: line => this.options.logService.info(line),
			onSaveNote: (note, title, description) => this.contextMenus.saveNote!(note, title, description),
			mayDiscard: async () => (await options.instantiationService.invokeFunction(accessor => accessor.get(IDialogService)).confirm({
				message: 'Discard your changes to this note?', primaryButton: 'Discard', cancelButton: 'Keep Editing'
			})).confirmed,
			openLink: link => void options.instantiationService.invokeFunction(accessor => accessor.get(IOpenerService)).open(link),
			onContextMenu: (ctx, x, y) => this.onSelectionMenu(ctx, x, y) // B8: the same menu in a card
		});
		this.chatHostWidget = new ReaderChatHost(this.chatHost, {
			ticketFolder: options.ticketFolder,
			instantiationService: options.instantiationService,
			// DEMOW-0159 (items 3 and 4): this card keeps ONE chat conversation under its own key
			key: this.cardId,
			// DEMOW-0159 (the chat understands the material): the chat of this card knows the file the document shows
			// now and the pages around it, and can search or read the whole file with its reader_material tool. Only
			// this ticket's own attachments/ folder is read: nothing outside the card goes into a question.
			// DEMOW-0159 card 8: while the left column shows a WEBSITE the material is that page (its title, its
			// address and the text of the page), so a question about "this page" is answered from the page.
			material: () => this.materialProvider(),
			onDidChangeLeastHeight: () => this.applyRowLayout(),
			notes: { element: this.notesHost, make: messages => this.makeChatNote(messages) },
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
			// DEMOW-0159 card 7: the two columns also follow the width of the card at the share of this card, so the
			// window growing or shrinking keeps the same share (the sash moves with them)
			this.applySplitLayout(width);
			this.applyRowLayout();
		};
		applyStackLayout(this.element.clientWidth);
		const layoutObserver = typeof mainWindow.ResizeObserver === 'function'
			? new mainWindow.ResizeObserver(entries => {
				const width = entries.filter(e => e.target === this.element).pop()?.contentRect.width ?? this.element.clientWidth;
				applyStackLayout(width);
			})
			: undefined;
		layoutObserver?.observe(this.element);
		layoutObserver?.observe(this.rightPane); // (the toolbar above it can take a second row)
		this._register(toDisposable(() => layoutObserver?.disconnect()));

		// DEMOW-0159 card 8: the page follows the card. Another tab, a closed ticket or another ticket in the same place
		// hides it (the page is NOT loaded again); the card coming back shows it where the user left it.
		this._register(this.options.instantiationService.invokeFunction(accessor =>
			accessor.get(IEditorService).onDidVisibleEditorsChange(() => this.websiteView?.refreshVisibility())));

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

		// DEMOW-0159 (Notes cards): the card column shows the stored clips as voice cards at once, before the files
		// are read: a reading that plays while the page draws itself again gets its card and its pause button back
		// without a wait
		this.notesView.setClips(this.value.audioClips);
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
		// built with it. The order matters: the chat first (it hides its widget and disposes the listeners of
		// the docked host), then the notes view (it hands the living readings of its voice cards over and takes
		// the cards down), then the document view (the listeners of the document open now, the open PDF pages and
		// their scroll / mouse listeners), and finally this class's own listeners (the file select and the Import
		// button). super.dispose() releases those last ones, so reopening the same ticket builds one card again
		// and nothing of the old one is left on the page.
		// DEMOW-0147: the page throws the card away also when it only draws itself again. Then its readings go on
		// and the next card shows them; when the user left the page, they end here.
		const shown = this.isTicketPageShown();
		if (!shown) {
			readerReadings.leave(this.cardId);
		}
		if (readerCardsOnPage.get(this.cardId) === this) {
			readerCardsOnPage.delete(this.cardId);
		}
		this.chatHostWidget.dispose();
		this.notesView.dispose();
		this.documentView.dispose();
		// DEMOW-0159 card 8: the website of this card goes with it (its page is hidden, not thrown away: a card that
		// comes back finds it where it was; the browser view itself is destroyed once no card wants it)
		this.websiteView?.dispose();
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
	 * shown next is the one the card had before, and when that one is gone the first file that is left).
	 * DEMOW-0159 card 8: the websites this card opened stand in the SAME dropdown, after the files, named by the title
	 * of their page with its address; picking one brings that page back in the left column. */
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
		const chosen = this.fillFileSelect(preferred);
		if (!chosen) {
			// nothing at all: the card goes back to its empty look
			this.documentView.showEmpty('No document yet. Use Import to add a PDF, Markdown (.md) or text (.txt) file, or Open website to read a web page.');
		} else if (chosen.startsWith(READER_WEBSITE_OPTION)) {
			await this.showWebsite(chosen.slice(READER_WEBSITE_OPTION.length));
		} else {
			await this.openFile(chosen);
		}
		void this.notesView.refresh();
	}

	/** DEMOW-0159 card 8: fills the File dropdown - the files of this ticket first (their names), then the websites
	 *  this card opened (the title of the page with its address) - and returns the entry the card should show now: a
	 *  file name, `website:<address>` or undefined when the card has neither (an empty look). The cross next to the
	 *  dropdown is shown when there is something to remove at all. */
	private fillFileSelect(preferred?: string): string | undefined {
		clearNode(this.fileSelect);
		const sites = this.value.websites ?? [];
		if (!this.knownFiles.length && !sites.length) {
			hide(this.removeFileBtn);
			const option = append(this.fileSelect, $('option', undefined, 'No file yet - use Import or Open website')) as HTMLOptionElement;
			option.value = '';
			return undefined;
		}
		show(this.removeFileBtn);
		for (const f of this.knownFiles) {
			const option = append(this.fileSelect, $('option', undefined, f.name)) as HTMLOptionElement;
			option.value = f.name;
		}
		for (const s of sites) {
			const option = append(this.fileSelect, $('option', undefined, readerWebsiteLabel(s.title, s.url))) as HTMLOptionElement;
			option.value = READER_WEBSITE_OPTION + s.url;
		}
		// what it shows: a website when the card shows one now (the address it saved, or the first one), otherwise a
		// file - the preferred one, the saved one or the first. The dropdown stands on that entry: it shows what the
		// left column shows now, not only its first option (a website was still listed on book.pdf before).
		const saved = sites.find(s => s.url === this.value.websiteUrl);
		if ((this.websiteShown || saved) && sites.length) {
			const at = READER_WEBSITE_OPTION + (saved?.url ?? sites[0].url);
			this.fileSelect.value = at;
			return at;
		}
		if (!this.knownFiles.length) {
			return undefined; // a website the card cannot open any more and no file: the empty look
		}
		const shown = preferred && this.knownFiles.some(f => f.name === preferred) ? preferred : (this.value.fileName && this.knownFiles.some(f => f.name === this.value.fileName) ? this.value.fileName : this.knownFiles[0].name);
		this.fileSelect.value = shown;
		return shown;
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
		if (name.startsWith(READER_WEBSITE_OPTION)) {
			// DEMOW-0159 card 8: the cross takes the website that is listed now out of this card's list. Nothing of the
			// page is deleted (it lives on the web): only its name and its address leave the list.
			this.removeWebsite(name.slice(READER_WEBSITE_OPTION.length));
			return;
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
		// DEMOW-0159 card 8: a file is shown in the left column instead of a website, so the saved website address is
		// cleared: a re-open of the ticket comes back to this file, not to the page. The two things the left column can
		// show are never on screen at once: the file comes up and the website (when the card built one) is hidden, its
		// page hidden with it, not loaded again.
		this.websiteShown = false;
		this.applyWebsiteMode();
		this.websiteView?.hide();
		this.updateValue({ fileName: name, kind, filePath: uri.toString(), websiteUrl: undefined });
		await this.documentView.open(uri, name, { page: this.value.page, zoom: this.value.zoom });
		// DEMOW-0159 (the chat understands the material): the document shows the new file now, so the material chip of
		// the card's chat names it (updateValue above ran before the file was open and still named the old one)
		this.chatHostWidget.refreshMaterial();
	}

	/**
	 * DEMOW-0159 card 8: the website part of this card, built the first time one is shown. The page itself is the
	 * program's own browser (the platform browserView the Browser tab uses - not an iframe, no new dependency), placed
	 * in the left column and following it: it moves when the ticket page is scrolled and it is re-sized when the two
	 * columns change. A card that only reads files never builds it.
	 */
	private ensureWebsiteView(): ReaderWebsiteView | undefined {
		if (this.websiteView) {
			return this.websiteView;
		}
		try {
			this.websiteView = new ReaderWebsiteView(this.leftPane, {
				instantiationService: this.options.instantiationService,
				logService: this.options.logService,
				notificationService: this.options.notificationService,
				cardId: this.cardId,
				// the address the card saved (a re-open of the ticket comes back to the same page)
				url: this.value.websiteUrl,
				// a navigation (a link the user pressed opens in this same column): the address goes with the value, so a
				// re-open shows the page the user ended on, and the dropdown lists it
				onUrlChange: url => {
					const sites = [...(this.value.websites ?? [])];
					if (!sites.some(s => s.url === url)) {
						sites.push({ url });
					}
					this.updateValue({ websiteUrl: url, websites: sites });
					this.fillFileSelect();
				},
				// the title of the page names it in the dropdown and in the source line of a note
				onTitleChange: title => this.onWebsiteTitle(title),
				// a press in the page is a press beside the picked messages of the chat
				onUserInput: () => this.chatHostWidget.clearPicked(),
				// one of the four buttons above the page
				onAction: (action, text) => this.onWebsiteAction(action, text),
				// another tab or a closed ticket: the page is hidden, not re-loaded
				isShown: () => !this._store.isDisposed && this.isTicketPageShown(),
				// Back when the page has no history of its own: the page the card was left on before a file was shown, or
				// the first website of the card (a fresh page has no history, so Back must still bring a page back)
				fallbackUrl: () => this.value.websiteUrl || (this.value.websites ?? [])[0]?.url || ''
			});
		} catch (err) {
			// one plain sentence first, then the original error (the UI rules)
			this.options.notificationService.error(`The website cannot be shown here. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return undefined;
		}
		return this.websiteView;
	}

	/** DEMOW-0159 card 8 (item 1): the Open website button and the website entries of the File dropdown. The left
	 *  column shows the website: its address box (with Back, Forward, Reload), the four buttons for a selected passage
	 *  and the page under them. Without an address the box is empty and the user types one. */
	private async showWebsite(url?: string): Promise<void> {
		const view = this.ensureWebsiteView();
		if (!view) {
			return;
		}
		this.websiteShown = true;
		this.applyWebsiteMode();
		view.show();
		const at = url ? readerWebsiteAddressOf(url).url : undefined;
		const saved = at ?? (readerWebsiteAddressOf(this.value.websiteUrl).url);
		if (saved) {
			await view.open(saved);
		} else if (!view.url) {
			view.focusAddress(); // nothing to open yet: the address box is in front of the user
		}
	}

	/** DEMOW-0159 card 8: only one of the two things the left column can show is on screen at a time - a file or a
	 *  website (the other one stays where it was, so coming back needs no reload). */
	private applyWebsiteMode(): void {
		this.documentView.domNode.style.display = this.websiteShown ? 'none' : '';
		if (this.websiteView) {
			this.websiteView.domNode.style.display = this.websiteShown ? '' : 'none';
		}
	}

	/** DEMOW-0159 card 8: the page named itself. The website of the card carries that title now: the dropdown lists it
	 *  by it and the source line of a note says it with the address. */
	private onWebsiteTitle(title: string): void {
		const at = this.websiteView?.url ?? this.value.websiteUrl;
		if (!at || !(title ?? '').trim()) {
			return;
		}
		const sites = [...(this.value.websites ?? [])];
		const entry = { url: at, title: title.trim() };
		const index = sites.findIndex(s => s.url === at);
		if (index >= 0) {
			sites[index] = entry;
		} else {
			sites.push(entry);
		}
		this.updateValue({ websites: sites });
		this.fillFileSelect();
	}

	/** DEMOW-0159 card 8 (item 3): the cross takes the website that is listed now out of this card's list. Nothing of
	 *  the page is deleted; when it was the page shown now, the left column shows the next website or goes back to a
	 *  file of this ticket (or to the empty look when the card has neither). */
	private removeWebsite(url: string): void {
		const sites = (this.value.websites ?? []).filter(s => s.url !== url);
		this.updateValue({ websites: sites.length ? sites : undefined });
		this.fillFileSelect();
		if (this.websiteShown && this.websiteView && this.websiteView.url === url) {
			const next = sites[0]?.url;
			if (next) {
				void this.showWebsite(next);
			} else {
				this.websiteShown = false;
				this.updateValue({ websiteUrl: undefined });
				this.applyWebsiteMode();
				void this.refreshFiles();
			}
		}
	}

	/** DEMOW-0159 card 8: one of the four buttons above the page was pressed with the selected text. The same four
	 *  actions and the same results as the PDF selection menu: the quote and the source line go into the chat of this
	 *  card (Ask AI), a Note child ticket is made (Make note), the passage is read aloud (Read aloud) or a ticket of
	 *  the card's type is built (Make ticket). Their source is the title of the page and its address. */
	private onWebsiteAction(action: ReaderWebsiteAction, text: string): void {
		const context: IReaderSelectionContext = { place: 'document', text, fileName: this.websiteSourceName() };
		this.options.instantiationService.invokeFunction(accessor => {
			accessor.get(IReaderContextMenuService).runAction?.(action, context, {
				ticketFolder: this.options.ticketFolder,
				fileService: this.options.fileService,
				chatHost: this.chatHostWidget,
				tts: this.tts,
				refreshNotes: () => { void this.notesView.refresh(); },
				latestChatAnswer: () => this.chatHostWidget.latestAnswer(),
				makeTicketType: () => this.settings.makeTicketType
			});
		});
	}

	/** DEMOW-0159 card 8: the name a website passage carries as its source - the title of the page with its address. */
	private websiteSourceName(): string {
		const at = this.websiteView?.url ?? this.value.websiteUrl ?? '';
		return readerWebsiteLabel(this.websiteView?.title, at) || at;
	}

	/** DEMOW-0159 card 8 (item 3): what the chat of this card knows about the material now - the text of the website in
	 *  the left column while it shows one (its title, its address and the words of the page, as material only), the file
	 *  it shows otherwise. */
	private materialProvider(): IReaderMaterialProvider {
		if (this.websiteShown && this.websiteView) {
			const view = this.websiteView;
			return makeWebsiteMaterialProvider({
				title: () => view.title,
				url: () => view.url,
				text: () => view.pageText()
			});
		}
		return makeReaderMaterialProvider({
			position: () => this.documentView.materialPosition(),
			read: async name => (await this.options.fileService.readFile(URI.joinPath(this.options.ticketFolder, 'attachments', name))).value.buffer,
			kindOf: readerKindForFileName,
			pdf: openPdfDocument,
			// DEMOW-0159 card 6 (A): a file in a protected location the user has not allowed sends no text with the
			// question and its reader_material tool reads nothing of it (the one plain sentence is said instead)
			isProtected: name => this.isFileProtected(name)
		});
	}

	/**
	 * DEMOW-0159 card 6 (A): true when a file of this ticket is in a protected location the user has not allowed. The check
	 * is the one the program already has (`IAgentPermissionsService.protectedHit`, the Settings > Workspace Permissions
	 * entries and the built-in locations): a grant of the user on that location makes it not protected, so a file the user
	 * allowed goes with the question as before. A card without the service treats the file as not protected.
	 * The call carries this workspace the same way the program's own runs do, so the user's grants are found: the workspace
	 * folder as the allowed folder (a grant of "a project folder" then covers the file when its project holds it) and the
	 * workspace code (a grant of "a workspace" covers it). Without them the project of a path is unknown and neither a
	 * workspace nor a project grant of the user would match.
	 *
	 * DEMOW-0159 card 7: when the check itself cannot be run (it throws: the service is not there, the path cannot be
	 * looked at), the file counts as protected, so no text of it goes to the model by accident: the answer carries the
	 * one plain sentence instead.
	 */
	private async isFileProtected(name: string): Promise<boolean> {
		try {
			const service = this.options.instantiationService.invokeFunction(accessor => accessor.get(IAgentPermissionsService));
			const root = this.options.workspaceRoot ?? this.options.ticketFolder;
			this.readerWorkspaceCode ??= await this.options.workspacesExplorerService.resolveWorkspaceCode(root);
			const hit = await service.protectedHit(URI.joinPath(this.options.ticketFolder, 'attachments', name).fsPath, [root.fsPath], 'reader', undefined, 'read', this.readerWorkspaceCode);
			return !!hit;
		} catch {
			return true; // the check failed: the file is treated as protected (its text stays out of the question)
		}
	}

	private get contextMenus(): IReaderContextMenuService {
		return this.options.instantiationService.invokeFunction(accessor => accessor.get(IReaderContextMenuService));
	}

	/** Card 10: one note of the messages picked in the chat; it names what the left column shows now. */
	private async makeChatNote(messages: readonly IPickedChatMessage[]): Promise<boolean> {
		const from = this.websiteShown ? { fileName: this.websiteSourceName() } : this.documentView.materialPosition();
		const made = await this.contextMenus.makeChatNote!(messages, { fileName: from.fileName, page: (from as { page?: number }).page }, { ticketFolder: this.options.ticketFolder });
		if (made) {
			const now = readerCardsOnPage.get(this.cardId) ?? this; // (the page may have been drawn anew meanwhile)
			await now.notesView.refresh();
			now.notesHost.scrollIntoView({ block: 'nearest' });
		}
		return made;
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

	/**
	 * DEMOW-0159 item 5: a card's Source button was pressed. The document on the left goes back to the passage the
	 * card was made from: another file is opened first when the card's file is not the one shown now, a PDF jumps to
	 * its page, Markdown and text scroll to the first place the card's text appears. When the file is not in this
	 * ticket any more, one plain sentence says so. The card itself does not expand or fold and the card list does
	 * not move (item 5): only the document view is touched here.
	 */
	private onSourceClick(source: { fileName?: string; page?: number; text?: string }): void {
		const name = (source.fileName ?? '').trim();
		if (!name) {
			return; // the card has no source to go to
		}
		// DEMOW-0159 card 8: the note came from a WEBSITE (its source is the title of the page with its address). The
		// left column shows that page again and scrolls to the passage; a page that changed and does not hold the
		// passage any more stays at its top and one plain sentence says so.
		const site = readerWebsiteUrlIn(name);
		if (site) {
			void (async () => {
				await this.showWebsite(site);
				await this.websiteView?.revealText(source.text ?? '');
			})();
			return;
		}
		const found = this.knownFiles.find(f => f.name === name)
			?? this.knownFiles.find(f => f.name.toLowerCase() === name.toLowerCase());
		if (!found) {
			// the file is not in this ticket any more: one plain sentence in the document area (item 5)
			this.documentView.showMissingFile(name);
			return;
		}
		void (async () => {
			// DEMOW-0159 (item 4): the document opens the source file when it does not show it yet — also after
			// the "file is gone" message (the message shows no file at all), so pressing the Source of a card whose
			// file is there brings that file back with its passage, instead of leaving the message on the left
			if (!this.documentView.isShowing(found.name)) {
				this.fileSelect.value = found.name;
				await this.openFile(found.name);
			}
			this.documentView.reveal(source.page, source.text);
		})();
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
		// DEMOW-0159 (Notes cards): the new clip is a new voice card at the bottom of the Notes column
		this.notesView.setClips(this.value.audioClips);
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
		this.notesView.setClips(this.value.audioClips);
	}

	/**
	 * DEMOW-0159 card 7: the room the two columns of a card share: the card width less the gap between them, so the two
	 * columns plus the gap never reach past the card itself (a floor of 200 keeps a card that is still being laid out
	 * sane; the stacked layout ignores the flex sizes, so its grid decides there).
	 */
	private splitRoom(width: number): number {
		return Math.max(width - READER_COLUMN_GAP, 200);
	}

	/**
	 * DEMOW-0159 card 7: the width of the left column (the document) at the share of this card and the given card
	 * width; the right column (the notes and the chat) takes what is left, so the two least widths always hold. The
	 * left is never below 200 and the right never below 260 (the sum of the two plus the gap is the width a card
	 * stacks below, so at every two-column width both fit inside the card).
	 */
	private splitWidthFor(width: number): number {
		const room = this.splitRoom(width);
		const left = Math.round(room * this.splitFraction);
		return Math.max(READER_MIN_LEFT_WIDTH, Math.min(left, room - READER_MIN_RIGHT_WIDTH));
	}

	/** DEMOW-0159 card 7: puts the two columns at the share of this card (the left keeps its width, the right takes the
	 *  rest) and moves the sash into the middle of the gap between them. Runs at every width change of the card and at
	 *  every step of a drag, so the two widths are seen while the user drags. */
	private applySplitLayout(width: number): void {
		const left = this.splitWidthFor(width);
		this.leftPane.style.flex = `0 0 ${left}px`;
		this.rightPane.style.flex = '1 1 0';
		this.sash.layout();
		// DEMOW-0159 card 8: the page of the left column follows its new width (a sash drag, the one-press wider /
		// narrower, a window resize): the box it is placed over changed, so it is placed again
		this.websiteView?.scheduleLayout();
	}

	/** Card 10: the chat gets the height the user dragged to (or the default one), the Notes box takes the rest. */
	private applyRowLayout(): void {
		if (!this.chatHostWidget) {
			return; // (the chat is being built)
		}
		const least = this.chatHostWidget.leastHeight;
		if (this.element.classList.contains('reader-stacked')) {
			this.columns.style.gridTemplateRows = `minmax(0, 1fr) 200px ${Math.max(READER_CHAT_HEIGHT, least)}px`;
			return;
		}
		const room = this.rightPane.clientHeight;
		if (room > 0) {
			this.chatHost.style.flex = `0 0 ${readerChatHeight(room, this.notesFraction, least)}px`;
			this.rowSash.layout();
		}
	}

	/** DEMOW-0159 card 7: the x of the sash inside the two columns: the middle of the gap between them. */
	private sashLeftOf(): number {
		return this.splitWidthFor(this.element.clientWidth) + READER_COLUMN_GAP / 2;
	}

	/** DEMOW-0159 card 7: a drag of the sash put the left column at this width in pixels; it stops at the two least
	 *  widths (200 / 260), so neither column ever disappears, and the share of the card follows the width. */
	private setSplitFromWidth(leftWidth: number): void {
		const room = this.splitRoom(this.element.clientWidth);
		const left = Math.max(READER_MIN_LEFT_WIDTH, Math.min(leftWidth, room - READER_MIN_RIGHT_WIDTH));
		this.splitFraction = left / room;
		this.applySplitLayout(this.element.clientWidth);
	}

	/** DEMOW-0159 card 7: the share of this card goes with its value (once at the end of a drag and once at a double
	 *  click), so the ticket shows the same split when it is opened again. */
	private saveSplit(): void {
		this.updateValue({ splitFraction: Math.round(this.splitFraction * 1000) / 1000 });
	}

	private updateValue(patch: Partial<IReaderCardValue>): void {
		this.value = { ...this.value, ...patch };
		// DEMOW-0159 (the chat understands the material): the document moved (another PDF page, a saved zoom), so the
		// material chip of the card's chat names the place the user is looking at now
		this.chatHostWidget.refreshMaterial();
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