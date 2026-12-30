/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, hide, show } from '../../../../base/browser/dom.js';
import './media/reader.css'; // the look of the whole card (the document view, the notes list, the docked chat)
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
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
import { ReaderTts, ReaderAudioPlayer, takeClaimedAudio } from './readerTts.js';
import { IReaderCardValue, IReaderAudioClip, readerKindForFileName, makeNoteTitle } from '../common/reader.js';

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

/* DEMOW-0142 (fix 2 + DEMOW-0146): a Read aloud saves the card value and a save re-draws the ticket page, whose
 * scroll can jump to the bottom (the chat input) while the new audio is made and starts. The card therefore keeps
 * the place the page stood at for a short moment after a save and puts the page back ONLY when it jumped far
 * away on its own. A scroll the user made themselves is never fought with: a wheel step moves the page where the
 * user wants it and the kept place follows the card, so scrolling works right away after opening the ticket and
 * after pressing Read aloud, and stays where the user left it. */
const READER_PAGE_KEEP_MS = 2_000;
/** A jump of a re-draw moves the page by more than this many pixels (a wheel step is far less); only such a jump
 *  of the page is put back to the kept place. */
const READER_PAGE_JUMP_PX = 200;

/* DEMOW-0142 (round 2, fix 3 - the restart autoplay): a stored `autoplayClip` is honoured ONLY while the card that
 * made the reading by a REAL Read aloud press hands it over in this running program session (a page re-draw of one
 * of that card's saves loses the old card, the new one takes the intent from this hand-over). A card that only
 * OPENS (a re-open, a tab switch back, a program restart) has no live hand-over: the stored key is ignored and no
 * saved recording starts by itself. Once the row really played, the hand-over keeps the spot for a short grace
 * (only the save re-draw of that moment) so the reading goes on from the same place, never from the beginning. */
const READER_AUTOPLAY_HANDOVER_MS = 30_000;
const READER_AUTOPLAY_RESUME_GRACE_MS = 3_000;
const readerAutoplayHandovers = new Map<string, { fileName: string; text: string; until: number; started?: boolean; time?: number }>();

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
	private readonly documentView: ReaderDocumentView;
	private readonly notesView: ReaderNotesView;
	private readonly chatHostWidget: ReaderChatHost;
	private readonly tts: ReaderTts;
	private readonly options: IReaderWidgetOptions;

	private value: IReaderCardValue;
	private knownFiles: Array<{ name: string; kind: string }> = [];
	/** The read aloud players shown in the card (B4), rebuilt when the clips change. */
	private audioPlayers: ReaderAudioPlayer[] = [];
	/** The listeners of the rows drawn by the LAST renderAudioClips (B10); cleared before a new render. */
	private readonly audioDisposables = new DisposableStore();
	/**
	 * DEMOW-0142 (fix 1): the clip row that was just made by a REAL Read aloud press and that starts from the
	 * beginning by itself. It is kept in the card value only while it waits to start (`autoplayClip`, so a page
	 * re-draw of the ticket does not lose it) and is dropped from the value once its row really started, so a card
	 * that opens, a tab switch back or a program restart shows every saved row ready for a press and makes no sound
	 * by itself.
	 */
	private autoplayClip: IReaderAudioClip | undefined;
	/** DEMOW-0142 (fix 1): the row built for the autoplay clip, so a later render keeps the autoplay once. */
	private autoplayPlayer: ReaderAudioPlayer | undefined;
	/** DEMOW-0147 (the autoplay fix): the just-made clip as a plain record (fileName + text), so the autoplay
	 * survives a re-draw of the card even when the card value holds a NEW clip object of the same reading (a save
	 * writes the clip again, the Note child ticket replaces it). undefined: no reading waits to start. */
	private pendingAutoplay: { fileName: string; text: string } | undefined;
	/** DEMOW-0147: true once the row of the autoplay clip really started (its audio left `paused`): the intent is
	 * then dropped from the card value, so a card that opens from it later makes no sound by itself. */
	private autoplayStarted = false;
	/** DEMOW-0147 (the autoplay fix): the audio elements this card handed to the rows it drew anew (the elements of
	 * the rows the re-draw replaces). A row that keeps its audio goes on playing from the same spot; a row that does
	 * not (a reading that never started, a card that only opens) has its element given back, so a clip that was drawn
	 * twice on the card does not keep two audio elements of the same clip. */
	private carriedAudioElements: HTMLAudioElement[] = [];
	/** DEMOW-0142 (fix 2): the place of the card before the last card-value save re-drew the page (the card at the
	 * top edge of the page and how far it is scrolled in) and the time the place was saved (it is kept for
	 * READER_PAGE_KEEP_MS after it, until the user scrolls themselves). */
	private keepScrollPlace: { top: number; card?: string; into?: number } | undefined;
	private keepScrollSavedAt = 0;

	constructor(parent: HTMLElement, options: IReaderWidgetOptions, value: IReaderCardValue = {}) {
		super();
		this.options = options;
		this.value = value;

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
			onContextMenu: (ctx, x, y) => this.onSelectionMenu(ctx, x, y)
		});
		this.tts = new ReaderTts({
			credentialService: options.credentialService,
			fileService: options.fileService,
			notificationService: options.notificationService,
			conversionService: options.conversionService,
			ticketFolder: options.ticketFolder,
			// DEMOW-0142 (fix 3): the card decides whether this message is the same one it already showed, so the
			// same text can notice a DIFFERENT message again (no speech model first, a model error after setting one)
			// and never shows the same one twice (the row below carries it once, the box above would repeat it).
			onClipSaved: clip => { this.addAudioClip(clip); },
			// DEMOW-0142 (round 2): the claim facts of a reading go to the same log as the card's row-draw lines
			log: line => this.options.logService.info(line),
			// B4 / B5: the read aloud Note child ticket shows up right away and its folder is stored on the
			// clip, so a re-opened card can still open the note this reading aloud made (DEMOW-0123)
			onNoteMade: clip => { this.replaceAudioClip(clip); void this.notesView.refresh(); }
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

		void this.refreshFiles();
	}

	/** DEMOW-0142 (fix 2) + DEMOW-0146: a scroll of the page happened. A jump of a re-draw (the page moved far in
	 * one step while a save is fresh) puts the page back to the place it stood at, so the reading document and the
	 * new playback row stay on screen. A scroll the user made themselves is NOT fought with: a wheel step is small
	 * or the place is older than READER_PAGE_KEEP_MS, and then the kept place simply follows the card
	 * (`rememberCardPlace`), so the user can scroll right away after opening the ticket or pressing Read aloud and
	 * the page stays where the user left it. */
	private onCardPageScroll(): void {
		const place = this.keepScrollPlace;
		if (!place || Date.now() - this.keepScrollSavedAt > READER_PAGE_KEEP_MS) {
			return; // no place kept (the card just opened) or the place is older than the keep window: the user's own scroll stands
		}
		const page = this.element.closest('.entity-detail-editor');
		if (!(page instanceof mainWindow.HTMLElement)) {
			return; // the card is not on a ticket page (a test or another host): nothing to hold
		}
		const delta = this.element.getBoundingClientRect().top - page.getBoundingClientRect().top - (place.into ?? 0);
		if (Math.abs(delta) <= 2) {
			return; // the card is where it was: nothing to do
		}
		if (Math.abs(delta) < READER_PAGE_JUMP_PX) {
			// a small move: the user's own wheel / touch step (a re-draw jumps by hundreds of pixels). The kept place
			// follows the card, so the next jump of a re-draw lands where the user left the page.
			this.rememberCardPlace();
			return;
		}
		const before = page.scrollTop;
		page.scrollTop += delta;
		if (before === page.scrollTop) {
			// the page is too short to scroll that far: bring the card to the top edge instead
			const r = this.element.getBoundingClientRect();
			const host = page.getBoundingClientRect();
			if (r.top !== host.top) {
				this.element.scrollIntoView({ block: 'start' });
			}
		}
		// the user scrolled themselves: the kept place follows the card, so a wheel step is not pulled back
		this.rememberCardPlace();
	}

	/** DEMOW-0142 (fix 2): remembers where the card stands now (the card at the top edge of the page and how far it
	 * is scrolled in) and the time, so a jump of a re-draw within READER_PAGE_KEEP_MS lands the card back here. */
	private rememberCardPlace(): void {
		this.keepScrollPlace = this.placeOfCard();
		this.keepScrollSavedAt = Date.now();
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
		for (const player of this.audioPlayers) {
			player.dispose();
		}
		this.audioPlayers = [];
		this.audioDisposables.clear();
		this.chatHostWidget.dispose();
		this.notesView.dispose();
		this.documentView.dispose();
		this.tts.dispose();
		super.dispose();
	}

	/** Lists the readable files in the ticket's attachments/ and shows the saved one (or the first). */
	private async refreshFiles(): Promise<void> {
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
		if (this.knownFiles.length === 0) {
			const option = append(this.fileSelect, $('option', undefined, 'No file yet - use Import')) as HTMLOptionElement;
			option.value = '';
			this.documentView.showEmpty('No document yet. Use Import to add a PDF, Markdown (.md) or text (.txt) file.');
		} else {
			for (const f of this.knownFiles) {
				const option = append(this.fileSelect, $('option', undefined, f.name)) as HTMLOptionElement;
				option.value = f.name;
			}
			const saved = this.value.fileName && this.knownFiles.some(f => f.name === this.value.fileName) ? this.value.fileName : this.knownFiles[0].name;
			this.fileSelect.value = saved;
			await this.openFile(saved);
		}
		void this.notesView.refresh();
		this.renderAudioClips();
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
				latestChatAnswer: () => this.chatHostWidget.latestAnswer() // B6: Add to note uses the latest answer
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

	private addAudioClip(clip: IReaderAudioClip): void {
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
		// DEMOW-0142 (fix 1): only a clip the user just had made by a real Read aloud press starts by itself, and
		// only this one; every saved row is loaded ready for a press (see renderAudioClips).
		// DEMOW-0147: the intent is kept IN THE STORED VALUE too (`autoplayClip`), because a save of the card can
		// make the ticket page draw itself anew (a new card from the stored value) and the in-memory intent of the
		// old card is lost then; a card drawn from a stored value with `autoplayClip` starts that clip by itself.
		if (clip.fileName) {
			this.autoplayClip = clip;
			this.pendingAutoplay = { fileName: clip.fileName, text: clip.text }; // the intent survives a re-draw by value
			this.autoplayPlayer = undefined; // the row of the next render is the one that starts by itself
			// DEMOW-0142 (round 2, fix 1): a NEW reading is the card's autoplay now: the started flag of the
			// previous one must not make this one's row draw `ready` on the note-arrival render.
			this.autoplayStarted = false;
			// DEMOW-0142 (round 2, fix 3): a REAL Read aloud press hands the intent over to the cards this session
			// re-draws from the stored value; a card that only opens (re-open, tab back, restart) has no hand-over.
			readerAutoplayHandovers.set(this.options.ticketFolder.toString(), { fileName: clip.fileName, text: clip.text, until: Date.now() + READER_AUTOPLAY_HANDOVER_MS });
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

	/** DEMOW-0142 (round 2, fix 3): the card value's autoplay clip, honoured only while the card that made the
	 * reading handed it over in this running session (see readerAutoplayHandovers): a card that only OPENS (a
	 * re-open, a tab switch back, a program restart) finds no live hand-over and autoplays nothing. */
	private handedOverAutoplayClip(): IReaderAudioClip | undefined {
		const key = this.options.ticketFolder.toString();
		const handover = readerAutoplayHandovers.get(key);
		if (!handover) {
			return undefined;
		}
		if (handover.until < Date.now()) {
			readerAutoplayHandovers.delete(key); // the hand-over is old: forget it, the key in the value is inert
			return undefined;
		}
		const stored = this.value.autoplayClip;
		if (stored && stored.fileName && stored.fileName === handover.fileName && stored.text === handover.text) {
			return stored;
		}
		// DEMOW-0142 (round 2): a card built from a value saved BEFORE the intent was written still shows the
		// reading the press of THIS session made: the hand-over matches the clip on the card itself. (A card
		// that only opens - a re-open, a tab back, a restart - finds no live hand-over, so this never plays
		// an old reading by itself.)
		const clip = (this.value.audioClips ?? []).find(c => c.fileName === handover.fileName && c.text === handover.text);
		return clip;
	}

	/** DEMOW-0142 (round 2, fix 3): the spot (seconds) the handed-over reading stands at, for a card this
	 * session re-draws while that reading plays: the row resumes there, not from the beginning. */
	private handedOverResumeTime(clip: IReaderAudioClip): number | undefined {
		const handover = readerAutoplayHandovers.get(this.options.ticketFolder.toString());
		if (!handover || handover.until < Date.now() || !handover.started || handover.fileName !== clip.fileName || handover.text !== clip.text) {
			return undefined;
		}
		return handover.time && handover.time > 0 ? handover.time : undefined;
	}

	/** B4: shows one playable row per audio clip (play / pause + the text it speaks). */
	private renderAudioClips(): void {
		// DEMOW-0147 (a diagnostic, a recorded fact for a check): how the card draws its rows (the autoplay intent at
		// this draw). The check reads it from the console log to see which path a reading takes.
		this.options.logService.info(`[Reader] renderAudioClips: clips=${(this.value.audioClips ?? []).length} autoplayClip=${this.autoplayClip ? this.autoplayClip.fileName : 'none'} started=${this.autoplayStarted}`);
		// DEMOW-0142 (fix 1) + DEMOW-0147 + DEMOW-0148: before the rows are drawn anew, remember the rows whose audio
		// must go on: the row that plays right now and, when the autoplay clip has not started yet, the row of that
		// clip (the just-made reading). Their audio elements are handed to the new rows (`takeAudio` / `adoptAudio`), so
		// a re-draw of the card - a save of its value, the Note child ticket of the reading, a second reading made while
		// the first one plays - neither stops the audio nor starts it from the beginning again. Only ONE row of a clip
		// keeps an element (the one drawn for it last), so a clip drawn twice does not keep two audio elements.
		const playing = this.audioPlayers.find(p => p.isPlaying);
		// DEMOW-0142 (round 2, fix 3): the intent comes from THIS card (pendingAutoplay / autoplayClip) or from the
		// stored value ONLY while the making card handed it over in this session; a bare stored key never autoplays.
		const intentClip = this.pendingAutoplay ?? this.autoplayClip ?? this.handedOverAutoplayClip();
		const waiting = intentClip && !this.autoplayStarted && !playing ? this.audioPlayers.find(p => p.clipValue.fileName === intentClip.fileName && p.clipValue.text === intentClip.text) : undefined;
		const carriedBy = new Map<string, HTMLAudioElement>();
		// DEMOW-0142 (round 2, fix 1): the carry is keyed by the CLIP (fileName + text), not by the player object:
		// the new row of the same clip is a DIFFERENT object, and looking the taken element up by it found nothing -
		// every re-draw of a playing clip (its note arriving, a second reading while the first plays) rebuilt the
		// row from the file and stopped the sound. Keyed by clip, the row drawn for it takes the element over.
		const clipKey = (p: ReaderAudioPlayer): string => `${p.clipValue.fileName}|${p.clipValue.text}`;
		for (const p of [playing, waiting]) {
			if (p) {
				const k = clipKey(p);
				if (!carriedBy.has(k)) {
					carriedBy.set(k, p.takeAudio());
				}
			}
		}
		// the audio elements the card handed to rows of an EARLIER draw: they are given back when their clip is drawn
		// again, so a re-draw does not leave an element of a clip behind (a row the user paused keeps its pause)
		const givenBack = new Map<HTMLAudioElement, boolean>();
		for (const a of this.carriedAudioElements) { givenBack.set(a, false); }
		this.carriedAudioElements = [];
		for (const player of this.audioPlayers) {
			player.dispose();
		}
		this.audioPlayers = [];
		clearNode(this.audioHost);
		const clips = this.value.audioClips ?? [];
		// DEMOW-0150 (the chat fix): the card carries a class while it has recordings, so the stacked layout can put the
		// read aloud box in its own place (media/reader.css). The card height itself never changes with it.
		this.element.classList.toggle('reader-has-clips', clips.length > 0);
		if (!clips.length) {
			// show / hide from base/browser/dom.js: the same visibility the card's other boxes use
			// (display '' + aria-hidden removed vs display none + aria-hidden set)
			hide(this.audioHost);
			// DEMOW-0150 (the chat fix): with no recording the box is hidden, so it costs no room and the notes box
			// takes the whole rest of the column (media/reader.css).
			for (const a of givenBack.keys()) { a.pause(); }
			return;
		}
		show(this.audioHost);
		const title = append(this.audioHost, $('div.reader-audio-title', undefined, 'Read aloud'));
		title.style.fontSize = '11px';
		// B10: the listeners of the rows drawn now live in this store; a re-render clears it first, so the
		// rows of a card do not stack listeners every time a clip is added.
		this.audioDisposables.clear();
		// DEMOW-0142 (fix 4): the message of a failed / hint row is written ONCE, in its own row (the status
		// line of it), wrapped so it is fully visible also when the window is narrow; no second box repeats it.
		// DEMOW-0142 (fix 1): a card that OPENS (a saved card value) autoplays nothing: every row is loaded
		// ready for a press. Only the row of the clip a real Read aloud press just made starts by itself, from
		// the beginning, once (autoplayClip); a re-render keeps that once, so the note refresh of the same clip
		// does not start it a second time.
		// DEMOW-0142 (fix 1) + DEMOW-0147: a card that OPENS (a saved card value) autoplays nothing, UNLESS the value
		// carries the autoplay clip of a reading that waited to start (a page re-draw lost the card that was to start
		// it): that clip's row starts by itself, from the beginning, once. The key is kept in the value while it
		// waits and dropped once its row really started, so a later card that only opens autoplays nothing.
		const storedAutoplay = this.autoplayClip ?? this.handedOverAutoplayClip();
		if (storedAutoplay && !this.autoplayClip) {
			this.autoplayClip = storedAutoplay; // a card drawn from a stored value takes its intent from the hand-over
		}
		// DEMOW-0147 (the autoplay fix): the intent clip of this card, matched by fileName + text (a re-draw holds a
		// NEW clip object of the same reading, so a reference match would lose the intent and draw the row ready).
		const intent = this.pendingAutoplay
			? (this.autoplayClip && this.autoplayClip.fileName === this.pendingAutoplay.fileName ? this.autoplayClip : undefined)
			: this.autoplayClip;
		const isIntent = (clip: IReaderAudioClip): boolean => !!intent && clip.fileName === intent.fileName && clip.text === intent.text;
		for (let i = 0; i < clips.length; i++) {
			const clip = clips[i];
			// DEMOW-0142 (fix 1) + DEMOW-0147: a clip whose row keeps its audio (the one that plays, the one the
			// autoplay clip waits in) takes that audio element over (`adoptAudio`) and keeps it from the same spot,
			// without a restart. The new row is built as usual (it shows the updated clip with its note), only its
			// audio is the carried one. A clip that is NOT one of those is loaded from the file as before, with
			// autoplay only for the just-made clip.
			const player = new ReaderAudioPlayer(this.audioHost, clip, this.options.fileService);
			this.audioPlayers.push(player);
			// DEMOW-0148: a clip this render already drew (the same clip is on the card twice) is drawn WITH
			// autoplay too, so its own row really starts once; a render keeps that once.
			const alreadyDrew = this.audioPlayers.some(p => p !== player && p.isPlayingClipOf(clip));
			// DEMOW-0147: the autoplay row is the row of the intent clip (the just-made one, or the one the stored
			// value carries); a row drawn for it once is the one that starts, a re-render does not start it again.
			const autoplay = (isIntent(clip) && this.autoplayPlayer === undefined) || alreadyDrew;
			// DEMOW-0147: a reading is drawn again while it is made and when its Note child ticket arrives; the row of
			// the intent clip keeps the autoplay even when this card drew a row for it once already (the note refresh
			// must not leave the reading without its start), while a re-draw of a card that only opens does not.
			const autoplayRow = autoplay || (isIntent(clip) && !this.autoplayStarted);
			// DEMOW-0147 (a diagnostic, a recorded fact for a check): the row of this clip and how it was drawn
			this.options.logService.info(`[Reader] row draw: ${clip.fileName} autoplayRow=${autoplayRow} autoplayStarted=${this.autoplayStarted} carried=${carriedBy.has(`${clip.fileName}|${clip.text}`)}`);
			// DEMOW-0147 (diagnostic, a recorded fact): how the row was drawn (carried = it took the audio of the row
			// before over; autoplay = it starts by itself; ready = it waits for a press). A check reads it to see the
			// re-draw path of a reading.
			const carried = carriedBy.get(`${clip.fileName}|${clip.text}`);
			player.domNode.setAttribute('data-reader-audio-draw', carried ? 'carried' : (autoplayRow ? 'autoplay' : 'ready'));
			if (autoplayRow && this.autoplayPlayer === undefined) {
				this.autoplayPlayer = player;
			}
			if (carried) {
				player.adoptAudio(carried, autoplayRow);
				this.carriedAudioElements.push(carried); // this row owns the element now
			} else {
				// DEMOW-0147: a row that is NOT carried (a re-draw of the card while the reading waits, or a card that
				// only opens) loads its file; the autoplay row starts by itself, the others stay ready for a press.
				// DEMOW-0142 (round 2, fix 2): the autoplay row takes the silent element the press started inside
				// the permission window (if the press made one): a speech service that answers seconds late then
				// still gets its start - the engine accepts the src swap on the primed element. A claim handed
				// back by a re-drawn card carries the spot of a reading that already played: that row resumes there.
				let resumeFrom = autoplayRow ? this.handedOverResumeTime(clip) : undefined;
				if (autoplayRow) {
					const claim = takeClaimedAudio(this.options.ticketFolder.toString(), line => this.options.logService.info(line));
					if (claim) {
						player.useClaimedAudio(claim.element, this.options.ticketFolder.toString());
						if (resumeFrom === undefined && claim.resumeAt !== undefined && claim.resumeAt > 0) {
							resumeFrom = claim.resumeAt;
						}
					}
				}
				void player.load(this.options.ticketFolder, autoplayRow, resumeFrom);
			}
			// DEMOW-0147: the audio elements of an EARLIER draw that no row of this draw takes over (a row the user
			// paused, a row whose clip is drawn once more from its file) are given back: they are stopped, so the card
			// keeps one audio element per clip and a paused time stays where the user paused it.
			for (const [a, seen] of givenBack) {
				if (!seen && !this.carriedAudioElements.includes(a) && ![...carriedBy.values()].includes(a)) {
					givenBack.set(a, true);
					a.pause();
					this.carriedAudioElements.push(a);
				}
			}
			// DEMOW-0147: the row that starts the autoplay clip is watched here (not in the row): when its audio
			// really plays (not paused, time past 0), the intent is dropped from the card value, so a card that
			// opens from the saved value later makes no sound by itself. The watch is a short setTimeout chain (a
			// check reads the DOM every 0.5 s; a long interval would only slow the page down) and stops with the card.
			if (autoplayRow && !this.autoplayStarted) {
				const watchIntent = this.pendingAutoplay ?? (this.autoplayClip ? { fileName: this.autoplayClip.fileName, text: this.autoplayClip.text } : undefined);
				let ticks = 0;
				const watchStarted = () => {
					if (!this.element.isConnected || this.autoplayStarted) {
						return; // the card is off the page (closed) or the intent is already dropped
					}
					ticks += 1;
					const a = player.audioNode();
					if (a && !a.paused && a.currentTime > 0) {
						// DEMOW-0142 (round 2, fix 1): a row of an EARLIER reading that starts only after a newer
						// Read aloud was pressed must not mark THAT newer reading as started (that used to draw
						// the newer row `ready` on the next render and leave it without its start). The watch
						// drops the card's intent only while this row's clip IS the card's current intent.
						const current = this.pendingAutoplay ?? this.autoplayClip ?? this.handedOverAutoplayClip();
						if (!watchIntent || !current || current.fileName !== watchIntent.fileName || current.text !== watchIntent.text) {
							return; // a newer reading owns the card's intent now: this watch leaves it alone
						}
						this.autoplayStarted = true;
						// DEMOW-0142 (round 2, fix 3): the reading really started: the hand-over now only keeps its
						// SPOT for a short grace (so the save re-draw of this moment resumes the playing row where it
						// stands), and expires by itself: a card drawn from the stored value after the grace (a
						// re-open, a tab switch back, a restart) autoplays nothing.
						const handoverKey = this.options.ticketFolder.toString();
						const handover = readerAutoplayHandovers.get(handoverKey);
						if (handover && watchIntent && handover.fileName === watchIntent.fileName && handover.text === watchIntent.text) {
							handover.started = true;
							handover.time = a.currentTime;
							handover.until = Date.now() + READER_AUTOPLAY_RESUME_GRACE_MS;
						}
						// the intent is dropped by value, so a re-draw of the card does not start it a second time
						if (this.pendingAutoplay && watchIntent && this.pendingAutoplay.fileName === watchIntent.fileName && this.pendingAutoplay.text === watchIntent.text) {
							this.pendingAutoplay = undefined;
						}
						if (this.autoplayClip && watchIntent && this.autoplayClip.fileName === watchIntent.fileName && this.autoplayClip.text === watchIntent.text) {
							this.autoplayClip = undefined; // the next save writes the value without the key
						}
						if (this.value.autoplayClip && watchIntent && this.value.autoplayClip.fileName === watchIntent.fileName && this.value.autoplayClip.text === watchIntent.text) {
							this.value = { ...this.value, autoplayClip: undefined }; // a card drawn from the value later autoplays nothing
						}
						return;
					}
					if (ticks < 80) { // 20 s: enough for an isolated instance to start a hidden audio
						mainWindow.setTimeout(watchStarted, 250);
					}
				};
				mainWindow.setTimeout(watchStarted, 250);
			}
			// DEMOW-0148: the row knows the audio elements of the OTHER rows of this card (the card passes them), so
			// a press on its play button stops the row that plays and only one clip plays at a time. The elements this
			// card handed to its rows of an earlier draw are among them, so a new reading also stops the one that plays.
			const others: HTMLAudioElement[] = [...this.carriedAudioElements];
			for (const other of this.audioPlayers) {
				if (other !== player && !others.includes(other.audioNode())) {
					others.push(other.audioNode());
				}
			}
			player.setOtherAudioElements(others.filter(a => a !== player.audioNode()));
			// B4: the note this reading aloud made can be opened from the card, not only from the notes list
			this.addNoteButton(player);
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
		// DEMOW-0147: a save of the card can make the ticket page draw itself anew (a new card from the stored
		// value), which loses the in-memory autoplay intent of this card. The intent is therefore written into the
		// stored value with every save while a reading waits to start (`autoplayClip`), and a card drawn from that
		// value starts that clip by itself. Once its row really started (`autoplayStarted`), the key is dropped from
		// the value this card hands back, so a card that only OPENS (a re-open, a tab switch back, a restart) from
		// the saved value makes no sound by itself.
		if ((this.pendingAutoplay || this.autoplayClip) && !this.autoplayStarted) {
			const intent = this.pendingAutoplay ?? (this.autoplayClip ? { fileName: this.autoplayClip.fileName, text: this.autoplayClip.text } : undefined);
			if (intent && (this.value.autoplayClip?.fileName !== intent.fileName || this.value.autoplayClip?.text !== intent.text)) {
				// the intent is written into the stored value by value, so a page re-draw that builds a new card from
				// the value starts the same clip by itself (a reference match would lose it)
				this.value = { ...this.value, autoplayClip: { fileName: intent.fileName, text: intent.text, createdAt: this.autoplayClip?.createdAt } };
			}
		} else if (!this.pendingAutoplay && !this.autoplayClip && this.autoplayStarted && this.value.autoplayClip) {
			this.value = { ...this.value, autoplayClip: undefined };
		}
		this.options.onSave(this.value);
	}

	/** DEMOW-0142 (fix 2): the card at the top edge of the page and how far it is scrolled in, the same shape the
	 * ticket page keeps for itself (pagePlace.ts); undefined when the card is not on a page it can be placed on. */
	private placeOfCard(): { top: number; card?: string; into?: number } | undefined {
		const page = this.element.closest('.entity-detail-editor');
		if (!(page instanceof mainWindow.HTMLElement)) {
			return undefined;
		}
		const edge = page.getBoundingClientRect().top;
		const r = this.element.getBoundingClientRect();
		return { top: page.scrollTop, card: 'reader-card', into: Math.max(0, edge - r.top) };
	}
}