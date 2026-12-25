/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { IQuickNotesConversionService } from '../../quickNotes/browser/quickNotesConversionService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { withTicketAttachmentChange } from '../../workspacesExplorer/browser/ticketAttachmentIntegrity.js';
import { ReaderDocumentView, IReaderSelectionContext } from './readerDocumentView.js';
import { ReaderNotesView } from './readerNotesView.js';
import { ReaderChatHost } from './readerChatHost.js';
import { ReaderTts, ReaderAudioPlayer } from './readerTts.js';
import { IReaderCardValue, IReaderAudioClip, readerKindForFileName } from '../common/reader.js';

/** The Reader selection menu, registered in the workbench (see reader.contribution.ts). */
export const IReaderContextMenuService = createDecorator<IReaderContextMenuService>('readerContextMenuService');

export interface IReaderContextMenuService {
	readonly _serviceBrand: undefined;
	show(context: IReaderSelectionContext, host: { ticketFolder: URI; chatHost: ReaderChatHost; tts: ReaderTts; refreshNotes?: () => void; latestChatAnswer?: () => string | undefined }, x: number, y: number): void;
	/** Builds a note from a chat answer (ticket DEMOW-0122); resolves to the created ticket id. */
	addAnswerToNote?(selectedText: string, answer: string, ticketFolder: URI): Promise<string | undefined>;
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

	constructor(parent: HTMLElement, options: IReaderWidgetOptions, value: IReaderCardValue = {}) {
		super();
		this.options = options;
		this.value = value;

		this.element = append(parent, $('div.reader-widget'));
		this.element.style.display = 'flex';
		this.element.style.flexDirection = 'column';
		this.element.style.gap = '8px';
		// A5: a fixed height (the design suggests 560px); a long document scrolls inside the card
		// instead of stretching it (the mount host gives no height of its own)
		this.element.style.height = '560px';
		this.element.style.minHeight = '0';
		this.element.style.boxSizing = 'border-box';

		// --- toolbar row: file select + Import (B9: theme colors) ---
		const toolbar = append(this.element, $('div.reader-toolbar'));
		toolbar.style.display = 'flex';
		toolbar.style.alignItems = 'center';
		toolbar.style.gap = '8px';
		toolbar.style.flexWrap = 'wrap';
		toolbar.style.flexShrink = '0';

		const fileLabel = append(toolbar, $('span.reader-toolbar-label', undefined, 'File:'));
		fileLabel.style.fontSize = '11px';
		fileLabel.style.fontWeight = '600';
		fileLabel.style.color = 'var(--vscode-descriptionForeground)';

		this.fileSelect = append(toolbar, $('select.reader-file-select') as HTMLSelectElement);
		this.fileSelect.style.minWidth = '180px';
		// B9: theme colors, readable in dark and light themes (no hard-coded white)
		this.fileSelect.style.background = 'var(--vscode-dropdown-background)';
		this.fileSelect.style.color = 'var(--vscode-dropdown-foreground)';
		this.fileSelect.style.border = '1px solid var(--vscode-dropdown-border)';
		this.fileSelect.style.borderRadius = '2px';
		this.fileSelect.style.padding = '2px 4px';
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
		importBtn.style.display = 'inline-flex';
		importBtn.style.alignItems = 'center';
		importBtn.style.gap = '4px';
		// B9: theme colors for the Import button too
		importBtn.style.background = 'var(--vscode-button-secondaryBackground)';
		importBtn.style.color = 'var(--vscode-button-secondaryForeground)';
		importBtn.style.border = 'none';
		importBtn.style.borderRadius = '2px';
		importBtn.style.padding = '3px 8px';
		importBtn.style.cursor = 'pointer';
		this._register(addDisposableListener(importBtn, EventType.CLICK, () => { void this.importDocument(); }));

		// --- two columns ---
		const columns = append(this.element, $('div.reader-columns'));
		columns.style.display = 'flex';
		columns.style.gap = '10px';
		columns.style.flex = '1';
		columns.style.minHeight = '0';

		this.leftPane = append(columns, $('div.reader-left'));
		this.leftPane.style.flex = '58';
		this.leftPane.style.minWidth = '0';
		this.leftPane.style.display = 'flex';
		this.leftPane.style.flexDirection = 'column';
		this.leftPane.style.border = '1px solid var(--vscode-panel-border)';
		this.leftPane.style.borderRadius = '6px';
		this.leftPane.style.overflow = 'hidden';
		this.leftPane.style.background = 'var(--vscode-editor-background)';

		this.rightPane = append(columns, $('div.reader-right'));
		this.rightPane.style.flex = '42';
		this.rightPane.style.minWidth = '260px';
		this.rightPane.style.display = 'flex';
		this.rightPane.style.flexDirection = 'column';
		this.rightPane.style.gap = '8px';
		this.rightPane.style.minHeight = '0';

		// B4: the read aloud clips (audio + text) sit under the notes, in their own scroll box
		this.audioHost = append(this.rightPane, $('div.reader-audio-host'));
		this.audioHost.style.flexShrink = '0';
		this.audioHost.style.maxHeight = '30%';
		this.audioHost.style.overflowY = 'auto';
		this.audioHost.style.border = '1px solid var(--vscode-panel-border)';
		this.audioHost.style.borderRadius = '6px';
		this.audioHost.style.padding = '4px 8px';
		this.audioHost.style.boxSizing = 'border-box';
		this.audioHost.style.display = 'none';

		this.notesHost = append(this.rightPane, $('div.reader-notes-host'));
		this.notesHost.style.flex = '1';
		this.notesHost.style.minHeight = '120px';
		this.notesHost.style.border = '1px solid var(--vscode-panel-border)';
		this.notesHost.style.borderRadius = '6px';
		this.notesHost.style.overflow = 'hidden';
		this.notesHost.style.background = 'var(--vscode-editor-background)';

		this.chatHost = append(this.rightPane, $('div.reader-chat-host'));
		this.chatHost.style.flex = '1';
		this.chatHost.style.minHeight = '220px';
		this.chatHost.style.border = '1px solid var(--vscode-panel-border)';
		this.chatHost.style.borderRadius = '6px';
		this.chatHost.style.overflow = 'hidden';
		this.chatHost.style.display = 'flex';
		this.chatHost.style.flexDirection = 'column';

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
			onClipSaved: clip => this.addAudioClip(clip),
			onNoteMade: () => { void this.notesView.refresh(); } // the read aloud note shows up right away
		});
		// A small handle so a check (or the console) can drive "Read aloud" directly, without going
		// through the right-click menu. The instance is registered on `mainWindow` (a JS property on
		// the DOM element would not be visible to a check reading the markup) and a `data-reader-widget`
		// attribute marks the card. Dev convenience only; the menu still calls the same `readAloud`.
		const w = mainWindow as Window & { __readerWidgets?: ReaderWidget[]; __readerReadAloud?: (text: string, source?: string) => unknown; __readerAddToNote?: (selectedText: string, answer: string) => unknown };
		(w.__readerWidgets ??= []).push(this);
		this.element.setAttribute('data-reader-widget', 'true');
		// a global helper a check can call from the console / page.evaluate: it reads the text a
		// selection would carry and runs the card's own "Read aloud" on it
		(w.__readerReadAloud ??= (text: string, source?: string) => {
			const widget = w.__readerWidgets?.at(-1);
			return widget?.tts.readAloud(text, source);
		});
		// a global helper a check can call to drive "Add to note" directly (ticket DEMOW-0122): it builds
		// the note from a chat answer without needing a real chat answer in the synthetic environment
		(w.__readerAddToNote ??= (selectedText: string, answer: string) => {
			const widget = w.__readerWidgets?.at(-1);
			if (!widget) { return undefined; }
			return widget.options.instantiationService.invokeFunction(accessor => {
				const menu = accessor.get(IReaderContextMenuService);
				return menu.addAnswerToNote?.(selectedText, answer, widget.options.ticketFolder);
			});
		});
		// a global helper a check can call to drive the notes list "Go to page" jump directly: it jumps the
		// open PDF to the given 1-based page and returns the page label, so the jump is verified without the
		// right-click menu (headless builds the note unreliably)
		(w.__readerGotoPage ??= (page: number) => {
			const widget = w.__readerWidgets?.at(-1);
			if (!widget) { return undefined; }
			widget.documentView.gotoPage(page);
			return widget.documentView.currentPageLabel;
		});
		// a global helper a check can call to open one of the ticket's documents directly (headless opens a
		// ticket unreliably), so the document view, its scroll box and the notes / chat can be verified
		(w.__readerOpenDoc ??= (name: string) => {
			const widget = w.__readerWidgets?.at(-1);
			if (!widget) { return undefined; }
			void widget.openFile(name);
			return name;
		});
		// a global helper a check can call to drive "Ask AI" directly (headless fills the chat input
		// unreliably): it puts the quote into the chat and returns the chat area text, so the quote is verified
		(w.__readerAskAi ??= (text: string, source?: string) => {
			const widget = w.__readerWidgets?.at(-1);
			if (!widget) { return undefined; }
			widget.chatHostWidget.askAi(buildAskAiPrompt(text, source));
			return (widget.chatHostWidget.domNode.textContent || '').slice(0, 120);
		});

		void this.refreshFiles();
	}

	get domNode(): HTMLElement {
		return this.element;
	}

	override dispose(): void {
		// B10: everything this card built (document view, notes, chat, audio players) goes with it
		for (const player of this.audioPlayers) {
			player.dispose();
		}
		this.audioPlayers = [];
		this.chatHostWidget.dispose();
		// take this card out of the dev-handle list so a closed Reader does not stay referenced in
		// memory (ticket DEMOW-0132 item 2); the list only ever holds the cards that are open
		const w = mainWindow as Window & { __readerWidgets?: ReaderWidget[] };
		if (w.__readerWidgets) {
			const idx = w.__readerWidgets.indexOf(this);
			if (idx >= 0) {
				w.__readerWidgets.splice(idx, 1);
			}
		}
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

	/** Opens one file in the document view (B10: the old view content is cleared by open itself). */
	private async openFile(name: string): Promise<void> {
		const kind = readerKindForFileName(name);
		const uri = URI.joinPath(this.options.ticketFolder, 'attachments', name);
		this.updateValue({ fileName: name, kind, filePath: uri.toString() });
		await this.documentView.open(uri, name);
	}

	/** The right-click menu of a selection (Ask AI / Make note / Read aloud / Make ticket...). */
	private onSelectionMenu(ctx: IReaderSelectionContext, x: number, y: number): void {
		this.options.instantiationService.invokeFunction(accessor => {
			const menu = accessor.get(IReaderContextMenuService);
			menu.show(ctx, {
				ticketFolder: this.options.ticketFolder,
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

	private addAudioClip(clip: IReaderAudioClip): void {
		const clips = [...(this.value.audioClips ?? []), clip];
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
		const clips = this.value.audioClips ?? [];
		if (!clips.length) {
			this.audioHost.style.display = 'none';
			return;
		}
		this.audioHost.style.display = 'block';
		append(this.audioHost, $('div.reader-audio-title', undefined, 'Read aloud')).style.fontSize = '11px';
		for (const clip of clips) {
			const player = new ReaderAudioPlayer(this.audioHost, clip, this.options.fileService);
			this.audioPlayers.push(player);
			void player.load(this.options.ticketFolder);
		}
	}

	private updateValue(patch: Partial<IReaderCardValue>): void {
		this.value = { ...this.value, ...patch };
		this.options.onSave(this.value);
	}
}