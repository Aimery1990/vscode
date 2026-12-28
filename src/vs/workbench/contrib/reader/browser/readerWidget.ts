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
import { ReaderTts, ReaderAudioPlayer } from './readerTts.js';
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
	/** The last read aloud message the card shows in full (DEMOW-0142): a plain sentence + the original error,
	 * wrapped so it is never cut off, also when the window is narrow. */
	private lastAudioMessage: string | undefined;
	/** The DOM node of the message box above the audio rows (built with the first message). */
	private audioMessageBox: HTMLElement | undefined;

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

		// --- two columns ---
		const columns = append(this.element, $('div.reader-columns'));

		this.leftPane = append(columns, $('div.reader-left'));
		this.leftPane.style.border = `1px solid ${READER_THEME.panelBorder}`;
		this.leftPane.style.background = READER_THEME.editorBackground;

		this.rightPane = append(columns, $('div.reader-right'));

		// B4: the read aloud clips (audio + text) sit under the notes, in their own scroll box
		this.audioHost = append(this.rightPane, $('div.reader-audio-host'));

		this.notesHost = append(this.rightPane, $('div.reader-notes-host'));
		this.notesHost.style.border = `1px solid ${READER_THEME.panelBorder}`;
		this.notesHost.style.background = READER_THEME.editorBackground;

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
			onClipSaved: clip => { if (clip.fallbackReason) { this.lastAudioMessage = clip.fallbackReason; } this.addAudioClip(clip); },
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

		void this.refreshFiles();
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
		// DEMOW-0142: a clip row without a note ticket is a message row (a "no speech model" hint or a failure);
		// reading aloud the same text again replaces the last such row of this text instead of stacking another
		// one, so the card keeps one hint / error row, not one per press. A clip with a note (a real reading)
		// is always added as a new row.
		const same = existing.findIndex(c => c.text === clip.text && !c.noteTicket);
		const clips = same >= 0 && !clip.noteTicket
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
			if (existing.text === clip.text && !!existing.fileName && !existing.noteTicket) {
				index = i; // the last clip of this text that has no note yet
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

	/** B4: shows one playable row per audio clip (play / pause + the text it speaks). */
	private renderAudioClips(): void {
		for (const player of this.audioPlayers) {
			player.dispose();
		}
		this.audioPlayers = [];
		clearNode(this.audioHost);
		this.audioMessageBox = undefined;
		const clips = this.value.audioClips ?? [];
		if (!clips.length && !this.lastAudioMessage) {
			// show / hide from base/browser/dom.js: the same visibility the card's other boxes use
			// (display '' + aria-hidden removed vs display none + aria-hidden set)
			hide(this.audioHost);
			return;
		}
		show(this.audioHost);
		const title = append(this.audioHost, $('div.reader-audio-title', undefined, 'Read aloud'));
		title.style.fontSize = '11px';
		// DEMOW-0142: the last read aloud message (a plain sentence + the original error, or the "no speech model"
		// hint) is shown here in full: wrapped, never cut off, also when the window is narrow. The notification
		// toasts cut long text, so the card keeps the whole message visible.
		if (this.lastAudioMessage) {
			this.audioMessageBox = append(this.audioHost, $('div.reader-audio-message'));
			this.audioMessageBox.textContent = this.lastAudioMessage;
		}
		// B10: the listeners of the rows drawn now live in this store; a re-render clears it first, so the
		// rows of a card do not stack listeners every time a clip is added.
		this.audioDisposables.clear();
		// DEMOW-0142 item 2: only the newest clip of the card starts by itself; an older record on the same card
		// is loaded ready for a press, so several rows never play at the same time
		const newest = clips.length - 1;
		for (let i = 0; i < clips.length; i++) {
			const clip = clips[i];
			const player = new ReaderAudioPlayer(this.audioHost, clip, this.options.fileService);
			this.audioPlayers.push(player);
			void player.load(this.options.ticketFolder, i === newest);
			// B4: the note this reading aloud made can be opened from the card, not only from the notes list
			if (clip.noteTicket) {
				const openBtn = append(player.domNode, $('button.reader-audio-note', { type: 'button', title: 'Open the note this reading aloud made' }));
				const icon = append(openBtn, $('span'));
				icon.className = ThemeIcon.asClassName(Codicon.note);
				append(openBtn, $('span.reader-audio-note-label', undefined, 'Open note'));
				const noteTicket = clip.noteTicket;
				this.audioDisposables.add(addDisposableListener(openBtn, EventType.CLICK, () => this.openTicketPage(URI.file(noteTicket), makeNoteTitle(clip.text))));
			}
		}
	}

	private updateValue(patch: Partial<IReaderCardValue>): void {
		this.value = { ...this.value, ...patch };
		this.options.onSave(this.value);
	}
}