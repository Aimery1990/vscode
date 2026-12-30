/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/quickNotes.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Action } from '../../../../base/common/actions.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableMap, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { URI } from '../../../../base/common/uri.js';
import { IStatusOption } from '../../workspacesExplorer/common/ticketStatusPicker.js';
import { WORKSPACES_TICKET_DRAG_MIME } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { accSelectWrap, accShowMenu, IAccMenuItem } from '../../customModules/browser/componentCardStyles.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { IVoiceModelService } from '../../voiceModels/common/voiceModel.js';
import { IQuickNoteAttachment, IQuickNoteConversion, IQuickNoteItem, IQuickNotesService, QUICK_NOTE_DRAG_MIME, QuickNoteFileFormat, QuickNoteStatus } from '../common/quickNotes.js';
import { defaultNoteConversion, FILE_FORMAT_LABELS, pickDefaultTicketStatus, QUICK_NOTE_STATUSES } from '../common/quickNotesConversion.js';
import { applyQuickNoteClick, deleteNotesLabel, deleteNotesQuestion, EMPTY_QUICK_NOTE_SELECTION, IQuickNoteSelection, notesToDelete, pruneQuickNoteSelection, selectAllQuickNotes } from '../common/quickNotesSelection.js';
import { IQuickNoteTicketType } from './quickNotesDialogs.js';
import { IQuickNotesConversionService } from './quickNotesConversionService.js';
import { overlayHostOf } from '../../../browser/overlayHost.js';

/** UI-88: the value of the card's type select for a file conversion. */
const FILE_CONVERSION_VALUE = '__file__';

interface IActiveVoiceRecording {
	readonly noteId: string;
	readonly mediaRecorder: MediaRecorder;
	readonly stream: MediaStream;
	timer?: number;
	seconds: number;
	cancelled: boolean;
	selectionStart?: number;
	selectionEnd?: number;
}

interface IVoiceCardElements {
	readonly micBtn: HTMLButtonElement;
	readonly micIcon: HTMLElement;
	readonly statusEl: HTMLElement;
	readonly statusTextEl: HTMLElement;
}

/** One note as shown and what it was drawn from. */
interface IShownNoteCard extends IDisposable {
	readonly note: IQuickNoteItem;
	readonly signature: string;
	readonly cardEl: HTMLElement;
	readonly titleInput: HTMLInputElement;
	readonly textarea: HTMLTextAreaElement;
	readonly store: DisposableStore;
	readonly row: IShownConvertRow;
}

/** The type / status row: drawn again on its own when the types or statuses change. */
interface IShownConvertRow {
	el: HTMLElement;
	signature: string;
	readonly store: DisposableStore;
}

export class QuickNotesPane extends ViewPane {
	private static copiedNotePayload?: {
		text: string;
		attachments: Array<Omit<IQuickNoteAttachment, 'id' | 'createdAt'>>;
	};

	private listContainerEl?: HTMLElement;
	private readonly listDisposables = this._register(new DisposableStore());
	private readonly textareaById = new Map<string, HTMLTextAreaElement>();
	private readonly voiceUiById = new Map<string, IVoiceCardElements>();
	private readonly lastSelectionById = new Map<string, { start: number; end: number }>();
	private readonly transcribingNoteIds = new Set<string>();
	private activeRecording?: IActiveVoiceRecording;
	private activeAudioEl?: HTMLAudioElement;
	private activeAudioBlobUrl?: string;
	private activeAudioAttachmentId?: string;
	private activeAudioChipEl?: HTMLElement;
	private pendingFocusNoteId?: string;
	private lastCreatedNoteId?: string;
	/** UI-88: the global ticket types (templates), loaded once and again when templates change. */
	private ticketTypes?: readonly IQuickNoteTicketType[];
	private ticketTypesLoading?: Promise<void>;
	private readonly statusOptionsByType = new Map<string, Promise<readonly IStatusOption[]>>();
	/** UI-88: multi-select (Cmd / Ctrl+click, Shift+click, Cmd / Ctrl+A, Escape) for bulk delete. */
	private selection: IQuickNoteSelection = EMPTY_QUICK_NOTE_SELECTION;
	private readonly cardElById = new Map<string, HTMLElement>();
	/** UI-265: the cards as shown: one that has not changed stays the very element it is. */
	private readonly shownCards = this._register(new DisposableMap<string, IShownNoteCard>());
	/** The statuses of a type as last read, to tell whether they have changed. */
	private readonly statusOptionsShown = new Map<string, string>();
	private ticketTypesRead = 0;
	private lastFocusedNoteId?: string;
	private emptyEl?: HTMLElement;
	/** UI-90: the type / status row open (true) or closed (false) per note, for this window; unset: open only for a linked note. */
	private readonly convertRowOpenById = new Map<string, boolean>();

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IQuickNotesService private readonly quickNotesService: IQuickNotesService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IVoiceModelService private readonly voiceModelService: IVoiceModelService,
		@INotificationService private readonly notificationService: INotificationService,
		@IQuickNotesConversionService private readonly conversionService: IQuickNotesConversionService,
		@ICustomModulesService customModulesService: ICustomModulesService,
		@IDialogService private readonly dialogService: IDialogService
	) {
		super(
			options,
			keybindingService,
			contextMenuService,
			configurationService,
			contextKeyService,
			viewDescriptorService,
			instantiationService,
			openerService,
			themeService,
			hoverService
		);

		this._register(this.quickNotesService.onDidCreateNote(note => {
			this.lastCreatedNoteId = note.id;
			this.pendingFocusNoteId = note.id;
		}));

		this._register(this.quickNotesService.onDidChangeNotes(() => {
			// If the note currently being recorded was removed (e.g. deleted or cleared), abort recording
			if (this.activeRecording) {
				const stillExists = this.quickNotesService.getNotes().some(n => n.id === this.activeRecording!.noteId);
				if (!stillExists) {
					this.cancelActiveRecording();
				}
			}
			if (this.listContainerEl) {
				this.renderNotes();
			}
		}));

		this._register(customModulesService.onDidChangeModules(change => {
			if (change?.templates?.length !== 0) {
				void this.refreshTicketTypes();
			}
		}));

		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible && this.listContainerEl) {
				this.renderNotes();
				// what was drawn while hidden had no height yet
				this.textareaById.forEach(textarea => this.adjustTextareaHeight(textarea));
			}
		}));

		this._register({
			dispose: () => {
				this.cancelActiveRecording();
				this.stopActiveAudio();
			}
		});
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		container.classList.add('quick-notes-viewpane');

		const rootEl = append(container, $('.quick-notes-container'));
		this.listContainerEl = append(rootEl, $('.quick-notes-list', { tabIndex: '0', role: 'list', 'aria-multiselectable': 'true', 'aria-label': localize('quickNotes.listAria', "Quick Notes") }));
		this.registerTicketDrop(this.listContainerEl);
		this.registerSelectionKeys(this.listContainerEl);

		this.renderNotes();
	}

	private noteOrder(): string[] {
		return this.quickNotesService.getNotes().map(n => n.id);
	}

	private setSelection(next: IQuickNoteSelection): void {
		this.selection = next;
		for (const [id, el] of this.cardElById) {
			const on = next.selected.has(id);
			el.classList.toggle('is-selected', on);
			el.setAttribute('aria-selected', String(on));
		}
	}

	/** Cmd / Ctrl+A (outside text fields) selects all, Escape clears, Delete / Backspace deletes the selected notes. */
	private registerSelectionKeys(list: HTMLElement): void {
		this._register(addDisposableListener(list, EventType.KEY_DOWN, (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			const editable = !!target?.closest('textarea, input, select, [contenteditable="true"]');
			const mod = isMacintosh ? e.metaKey : e.ctrlKey;
			if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a' && !editable) {
				e.preventDefault();
				e.stopPropagation();
				this.setSelection(selectAllQuickNotes(this.noteOrder()));
			} else if (e.key === 'Escape' && this.selection.selected.size > 0) {
				e.preventDefault();
				e.stopPropagation();
				this.setSelection(EMPTY_QUICK_NOTE_SELECTION);
			} else if ((e.key === 'Delete' || e.key === 'Backspace') && !editable && this.selection.selected.size > 0) {
				e.preventDefault();
				e.stopPropagation();
				void this.deleteNotesConfirmed(notesToDelete(this.noteOrder(), this.selection));
			}
		}));
	}

	/** Deletes `ids`: one note right away (as before), several after one confirmation ("Delete 3 notes?"). */
	private async deleteNotesConfirmed(ids: readonly string[]): Promise<void> {
		if (ids.length === 0) {
			return;
		}
		if (ids.length > 1) {
			const { confirmed } = await this.dialogService.confirm({
				type: 'warning',
				message: deleteNotesQuestion(ids.length),
				detail: localize('quickNotes.deleteNotesDetail', "The selected notes and their attachments are deleted. This cannot be undone."),
				primaryButton: localize('quickNotes.deleteNotesButton', "Delete")
			});
			if (!confirmed) {
				return;
			}
		}
		const notes = this.quickNotesService.getNotes().filter(n => ids.includes(n.id));
		if (this.activeRecording && ids.includes(this.activeRecording.noteId)) {
			this.cancelActiveRecording();
		}
		if (this.activeAudioAttachmentId && notes.some(n => (n.attachments || []).some(a => a.id === this.activeAudioAttachmentId))) {
			this.stopActiveAudio();
		}
		this.selection = EMPTY_QUICK_NOTE_SELECTION;
		if (ids.length === 1) {
			this.quickNotesService.deleteNote(ids[0]);
		} else {
			this.quickNotesService.deleteNotes(ids);
		}
		this.listContainerEl?.focus();
	}

	/** Modifier clicks select cards; a plain click clears the selection; right-click on a selected card: bulk delete. */
	private registerCardSelection(cardEl: HTMLElement, noteId: string, store: DisposableStore): void {
		store.add(addDisposableListener(cardEl, EventType.MOUSE_DOWN, (e: MouseEvent) => {
			if (e.button !== 0) {
				return;
			}
			const toggle = isMacintosh ? e.metaKey : e.ctrlKey;
			const range = e.shiftKey;
			const target = e.target as HTMLElement | null;
			const inControl = !!target?.closest('textarea, input, select, button');
			if (!toggle && !range) {
				if (this.selection.selected.has(noteId) && target?.closest('.quick-note-actions')) {
					return; // UI-90: the "..." menu of a selected card acts on the whole selection ("Delete 3 Notes")
				}
				if (this.selection.selected.size > 0) {
					this.setSelection({ selected: new Set(), anchor: noteId });
				} else {
					this.selection = { selected: this.selection.selected, anchor: noteId };
				}
				return;
			}
			if (inControl && range && !toggle) {
				return; // Shift+click in a text field extends the text selection
			}
			e.preventDefault();
			e.stopPropagation();
			this.setSelection(applyQuickNoteClick(this.noteOrder(), this.selection, noteId, { toggle, range }, this.lastFocusedNoteId));
			this.listContainerEl?.focus();
		}));
		store.add(addDisposableListener(cardEl, EventType.CONTEXT_MENU, (e: MouseEvent) => {
			if (!this.selection.selected.has(noteId)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			const ids = notesToDelete(this.noteOrder(), this.selection, noteId);
			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: e.clientX, y: e.clientY }),
				getActions: () => [
					new Action('quickNotes.deleteSelected', deleteNotesLabel(ids.length), ThemeIcon.asClassName(Codicon.trash), true, () => this.deleteNotesConfirmed(ids)),
					new Action('quickNotes.clearSelection', localize('quickNotes.clearSelection', "Clear Selection"), undefined, true, async () => this.setSelection(EMPTY_QUICK_NOTE_SELECTION))
				]
			});
		}));
	}

	/** UI-88: a ticket row dragged from the Workspaces tree onto the list becomes a note (the ticket is not changed). */
	private registerTicketDrop(list: HTMLElement): void {
		const isTicketDrag = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes(WORKSPACES_TICKET_DRAG_MIME);
		this._register(addDisposableListener(list, EventType.DRAG_OVER, (e: DragEvent) => {
			if (!isTicketDrag(e)) {
				return;
			}
			e.preventDefault();
			if (e.dataTransfer) {
				e.dataTransfer.dropEffect = 'copy';
			}
			list.classList.add('ticket-drop-over');
		}));
		this._register(addDisposableListener(list, EventType.DRAG_LEAVE, (e: DragEvent) => {
			if (!list.contains(e.relatedTarget as Node | null)) {
				list.classList.remove('ticket-drop-over');
			}
		}));
		this._register(addDisposableListener(list, EventType.DROP, async (e: DragEvent) => {
			list.classList.remove('ticket-drop-over');
			if (!isTicketDrag(e)) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			let uri: URI | undefined;
			try {
				const payload = JSON.parse(e.dataTransfer?.getData(WORKSPACES_TICKET_DRAG_MIME) || '{}');
				uri = typeof payload.uri === 'string' ? URI.parse(payload.uri) : undefined;
			} catch {
				uri = undefined;
			}
			if (!uri) {
				return;
			}
			const note = await this.conversionService.createNoteFromTicket(uri);
			if (note) {
				this.focusNote(note.id);
			}
		}));
	}

	private ensureTicketTypes(): readonly IQuickNoteTicketType[] | undefined {
		if (!this.ticketTypes && !this.ticketTypesLoading) {
			this.ticketTypesLoading = this.conversionService.getTicketTypes().then(types => {
				this.ticketTypes ??= types;
			}, () => {
				this.ticketTypes ??= [];
			}).finally(() => {
				this.ticketTypesLoading = undefined;
				if (this.listContainerEl) {
					this.renderNotes();
				}
			});
		}
		return this.ticketTypes;
	}

	/** UI-265: a template was saved: the types and statuses are read again; only the rows that show something else now are drawn again. */
	private async refreshTicketTypes(): Promise<void> {
		if (!this.ticketTypes && !this.ticketTypesLoading) {
			return; // not needed so far
		}
		const read = ++this.ticketTypesRead;
		const used = [...this.statusOptionsByType.keys()];
		const [types, options] = await Promise.all([
			this.conversionService.getTicketTypes().catch(() => undefined),
			Promise.all(used.map(type => this.conversionService.getStatusOptions(type).catch(() => undefined)))
		]);
		if (read !== this.ticketTypesRead || this._store.isDisposed) {
			return;
		}
		this.ticketTypes = types ?? this.ticketTypes;
		used.forEach((type, i) => {
			const next = options[i];
			if (next) {
				this.statusOptionsByType.set(type, Promise.resolve(next));
				this.statusOptionsShown.set(type, JSON.stringify(next));
			}
		});
		if (this.listContainerEl) {
			this.renderNotes();
		}
	}

	private statusOptionsOf(ticketType: string): Promise<readonly IStatusOption[]> {
		const key = ticketType.toLowerCase();
		let pending = this.statusOptionsByType.get(key);
		if (!pending) {
			pending = this.conversionService.getStatusOptions(ticketType);
			this.statusOptionsByType.set(key, pending);
			pending.then(options => {
				if (!this.statusOptionsShown.has(key)) {
					this.statusOptionsShown.set(key, JSON.stringify(options));
				}
			}, () => { /* the row stays without statuses */ });
		}
		return pending;
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
	}

	override focus(): void {
		super.focus();
		const targetId = this.pendingFocusNoteId ?? this.quickNotesService.getNotes()[0]?.id;
		if (targetId) {
			this.focusNote(targetId);
		}
	}

	/** UI-219: whether spoken text for this note is still on its way (recording or transcribing). */
	isVoiceBusy(id: string): boolean {
		return this.activeRecording?.noteId === id || this.transcribingNoteIds.has(id);
	}

	focusNote(id: string): void {
		this.pendingFocusNoteId = id;
		const textarea = this.textareaById.get(id);
		if (textarea) {
			if (this.listContainerEl) {
				this.listContainerEl.scrollTop = 0;
			}
			textarea.focus();
			this.pendingFocusNoteId = undefined;
		}
	}

	private getTimestampParts(ts: number): { year: string; monthDay: string; time: string; full: string } {
		const date = new Date(ts);
		const yyyy = String(date.getFullYear());
		const mm = String(date.getMonth() + 1).padStart(2, '0');
		const dd = String(date.getDate()).padStart(2, '0');
		const hh = String(date.getHours()).padStart(2, '0');
		const min = String(date.getMinutes()).padStart(2, '0');
		return {
			year: `${yyyy}-`,
			monthDay: `${mm}-${dd}`,
			time: ` ${hh}:${min}`,
			full: `${yyyy}-${mm}-${dd} ${hh}:${min}`
		};
	}

	private formatRecordingDuration(totalSeconds: number): string {
		const mins = Math.floor(totalSeconds / 60);
		const secs = totalSeconds % 60;
		return `${mins}:${String(secs).padStart(2, '0')}`;
	}

	private adjustTextareaHeight(textarea: HTMLTextAreaElement): void {
		textarea.style.height = 'auto';
		const minHeight = 80;
		const maxHeight = 360;
		const nextHeight = Math.max(minHeight, Math.min(textarea.scrollHeight, maxHeight));
		textarea.style.height = `${nextHeight}px`;
	}

	private syncVoiceUiState(noteId: string): void {
		const ui = this.voiceUiById.get(noteId);
		if (!ui) {
			return;
		}
		const isRecording = this.activeRecording?.noteId === noteId;
		const isTranscribing = this.transcribingNoteIds.has(noteId);

		ui.micBtn.classList.toggle('recording', isRecording);
		ui.micBtn.classList.toggle('transcribing', !isRecording && isTranscribing);

		if (isRecording) {
			ui.micIcon.className = ThemeIcon.asClassName(Codicon.micFilled);
			ui.micBtn.title = localize('quickNotes.stopRecording', "Stop recording and transcribe");
			ui.micBtn.setAttribute('aria-label', localize('quickNotes.stopRecording', "Stop recording and transcribe"));
			ui.statusEl.classList.add('visible', 'recording');
			ui.statusTextEl.textContent = this.formatRecordingDuration(this.activeRecording?.seconds ?? 0);
		} else if (isTranscribing) {
			ui.micIcon.className = `${ThemeIcon.asClassName(Codicon.loading)} codicon-modifier-spin`;
			ui.micBtn.title = localize('quickNotes.transcribing', "Transcribing voice...");
			ui.micBtn.setAttribute('aria-label', localize('quickNotes.transcribing', "Transcribing voice..."));
			ui.statusEl.classList.add('visible');
			ui.statusEl.classList.remove('recording');
			ui.statusTextEl.textContent = localize('quickNotes.transcribingShort', "Transcribing...");
		} else {
			ui.micIcon.className = ThemeIcon.asClassName(Codicon.mic);
			ui.micBtn.title = localize('quickNotes.recordVoice', "Record voice input (Speech-to-Text)");
			ui.micBtn.setAttribute('aria-label', localize('quickNotes.recordVoice', "Record voice input (Speech-to-Text)"));
			ui.statusEl.classList.remove('visible', 'recording');
			ui.statusTextEl.textContent = '';
		}
	}

	private cancelActiveRecording(): void {
		const rec = this.activeRecording;
		if (!rec) {
			return;
		}
		rec.cancelled = true;
		if (rec.timer !== undefined) {
			mainWindow.clearInterval(rec.timer);
			rec.timer = undefined;
		}
		this.activeRecording = undefined;
		try {
			if (rec.mediaRecorder && rec.mediaRecorder.state !== 'inactive') {
				rec.mediaRecorder.stop();
			}
		} catch {
			// Ignore recorder stop errors
		}
		try {
			rec.stream.getTracks().forEach(track => track.stop());
		} catch {
			// Ignore track stop errors
		}
		this.syncVoiceUiState(rec.noteId);
	}

	private stopActiveRecording(): void {
		const rec = this.activeRecording;
		if (!rec) {
			return;
		}
		if (rec.timer !== undefined) {
			mainWindow.clearInterval(rec.timer);
			rec.timer = undefined;
		}
		this.activeRecording = undefined;
		try {
			if (rec.mediaRecorder && rec.mediaRecorder.state !== 'inactive') {
				rec.mediaRecorder.stop();
			} else {
				rec.stream.getTracks().forEach(track => track.stop());
			}
		} catch {
			rec.stream.getTracks().forEach(track => track.stop());
		}
		this.syncVoiceUiState(rec.noteId);
	}

	private async toggleVoiceRecording(noteId: string): Promise<void> {
		// If currently recording this note, stop and trigger transcription
		if (this.activeRecording?.noteId === noteId) {
			this.stopActiveRecording();
			return;
		}

		// Ignore click while this note is already transcribing
		if (this.transcribingNoteIds.has(noteId)) {
			return;
		}

		// If another note is recording, stop it first so its audio transcribes cleanly
		if (this.activeRecording) {
			this.stopActiveRecording();
		}

		const textarea = this.textareaById.get(noteId);
		const savedSel = this.lastSelectionById.get(noteId);
		const selectionStart = (textarea && typeof textarea.selectionStart === 'number')
			? textarea.selectionStart
			: savedSel?.start;
		const selectionEnd = (textarea && typeof textarea.selectionEnd === 'number')
			? textarea.selectionEnd
			: savedSel?.end;

		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			const audioChunks: BlobPart[] = [];
			const mediaRecorder = new mainWindow.MediaRecorder(stream);

			const recording: IActiveVoiceRecording = {
				noteId,
				mediaRecorder,
				stream,
				seconds: 0,
				cancelled: false,
				selectionStart,
				selectionEnd
			};
			this.activeRecording = recording;

			mediaRecorder.ondataavailable = (e: BlobEvent) => {
				if (e.data && e.data.size > 0) {
					audioChunks.push(e.data);
				}
			};

			mediaRecorder.onstop = async () => {
				if (recording.timer !== undefined) {
					mainWindow.clearInterval(recording.timer);
					recording.timer = undefined;
				}
				stream.getTracks().forEach(track => track.stop());

				if (this.activeRecording === recording) {
					this.activeRecording = undefined;
				}

				if (recording.cancelled) {
					this.syncVoiceUiState(noteId);
					return;
				}

				const noteExists = this.quickNotesService.getNotes().some(n => n.id === noteId);
				if (!noteExists || audioChunks.length === 0) {
					this.syncVoiceUiState(noteId);
					return;
				}

				this.transcribingNoteIds.add(noteId);
				this.syncVoiceUiState(noteId);

				try {
					const actualMime = (mediaRecorder && mediaRecorder.mimeType) || 'audio/webm';
					const audioBlob = new Blob(audioChunks, { type: actualMime });

					let audioKept = false;
					const keepAudio = async () => {
						if (audioKept) {
							return;
						}
						audioKept = true;
						try {
							const dataUrl = await this.blobToDataUrl(audioBlob);
							this.quickNotesService.addAttachment(noteId, {
								kind: 'audio',
								mimeType: actualMime,
								dataUrl,
								durationSeconds: Math.max(1, recording.seconds)
							});
						} catch {
							// Non-fatal: continue transcription even if audio attachment save failed
						}
					};
					// Optionally retain the recorded audio file as an attachment when user enabled Keep Voice Audio
					if (this.quickNotesService.getKeepVoiceAudio()) {
						await keepAudio();
					}

					const result = await this.voiceModelService.transcribeAudio(audioBlob);
					// UI-121: a recording whose transcription failed (fully or in part) is kept on the note, never lost
					if (result.error || !(result.text && result.text.trim())) {
						await keepAudio();
					}

					if (result.text && result.text.trim()) {
						this.insertTranscribedText(noteId, result.text.trim(), recording.selectionStart, recording.selectionEnd);
					}
					// UI-121: also when part of a long recording failed (the text of the other parts is in the note)
					if (result.error) {
						this.notificationService.warn(localize('quickNotes.transcribeWarn', "Voice Transcription: {0}", result.error));
					}
				} catch (err) {
					this.notificationService.error(localize('quickNotes.transcribeError', "Voice transcription error: {0}", (err as Error | undefined)?.message || String(err)));
				} finally {
					this.transcribingNoteIds.delete(noteId);
					this.syncVoiceUiState(noteId);
				}
			};

			mediaRecorder.start();
			recording.timer = mainWindow.setInterval(() => {
				recording.seconds += 1;
				this.syncVoiceUiState(noteId);
			}, 1000);
			this.syncVoiceUiState(noteId);
		} catch (err) {
			this.notificationService.error(localize('quickNotes.micError', "Unable to access microphone: {0}", (err as Error | undefined)?.message || String(err)));
			this.syncVoiceUiState(noteId);
		}
	}

	private insertTranscribedText(noteId: string, transcribed: string, recordedStart?: number, recordedEnd?: number): void {
		const note = this.quickNotesService.getNotes().find(n => n.id === noteId);
		if (!note) {
			return;
		}

		const textarea = this.textareaById.get(noteId);
		const existing = textarea ? textarea.value : note.content;
		const savedSel = this.lastSelectionById.get(noteId);

		let start = typeof recordedStart === 'number'
			? recordedStart
			: (savedSel ? savedSel.start : existing.length);
		let end = typeof recordedEnd === 'number'
			? recordedEnd
			: (savedSel ? savedSel.end : existing.length);

		if (start < 0 || start > existing.length) { start = existing.length; }
		if (end < 0 || end > existing.length) { end = existing.length; }
		if (start > end) { const tmp = start; start = end; end = tmp; }

		const beforeText = existing.substring(0, start);
		const afterText = existing.substring(end);
		let insertText = transcribed;
		if (start > 0 && !/\s$/.test(beforeText) && !/^\s/.test(insertText)) {
			insertText = ' ' + insertText;
		}
		if (end < existing.length && !/^\s/.test(afterText) && !/\s$/.test(insertText)) {
			insertText = insertText + ' ';
		}

		const nextValue = beforeText + insertText + afterText;
		const newCursorPos = start + insertText.length;

		this.quickNotesService.updateNote(noteId, nextValue);
		this.lastSelectionById.set(noteId, { start: newCursorPos, end: newCursorPos });

		if (textarea && textarea.isConnected) {
			textarea.value = nextValue;
			textarea.selectionStart = newCursorPos;
			textarea.selectionEnd = newCursorPos;
			this.adjustTextareaHeight(textarea);
			textarea.focus({ preventScroll: true });
		}
	}

	/** UI-219: draws the list again; the cursor stays in the text it was in (e.g. the stored notes or the ticket types arrive after start). */
	private renderNotes(): void {
		const focused = [...this.textareaById].find(([, el]) => el === el.ownerDocument.activeElement);
		const selection = focused && { start: focused[1].selectionStart, end: focused[1].selectionEnd };
		const movesToOther = !!this.pendingFocusNoteId;
		this.drawNotes();
		const textarea = focused && !movesToOther ? this.textareaById.get(focused[0]) : undefined;
		if (textarea && selection && textarea !== textarea.ownerDocument.activeElement) {
			textarea.focus({ preventScroll: true });
			textarea.setSelectionRange(selection.start, selection.end);
		}
	}

	private drawNotes(): void {
		if (!this.listContainerEl) {
			return;
		}

		const notes = this.quickNotesService.getNotes();
		for (const id of [...this.convertRowOpenById.keys()]) {
			if (!notes.some(n => n.id === id)) {
				this.convertRowOpenById.delete(id);
			}
		}

		for (const id of [...this.shownCards.keys()]) {
			if (!notes.some(n => n.id === id)) {
				this.dropNoteCard(id);
			}
		}
		if (notes.length === 0) {
			if (this.emptyEl) {
				return;
			}
			const emptyEl = this.emptyEl = append(this.listContainerEl, $('.quick-notes-empty'));
			append(emptyEl, $('span.quick-notes-empty-icon' + ThemeIcon.asCSSSelector(Codicon.note)));
			const textEl = append(emptyEl, $('.quick-notes-empty-text'));
			textEl.textContent = localize('quickNotes.empty', "No quick notes yet. Click the note icon in the top toolbar or the button below to create one.");

			const createBtn = append(emptyEl, $('button.quick-notes-empty-btn', { type: 'button' }));
			append(createBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.add)));
			const btnLabel = append(createBtn, $('span'));
			btnLabel.textContent = localize('quickNotes.newNoteBtn', "New Note");

			this.listDisposables.add(addDisposableListener(createBtn, EventType.CLICK, () => {
				const note = this.quickNotesService.createNote();
				this.focusNote(note.id);
			}));
			return;
		}

		this.listDisposables.clear();
		this.emptyEl?.remove();
		this.emptyEl = undefined;
		let at: ChildNode | null = this.listContainerEl.firstChild;
		for (const note of notes) {
			const before = this.cardElById.get(note.id);
			const cardEl = this.showNoteCard(note);
			if (at && at === before && cardEl !== before) {
				at = cardEl; // drawn again in the same place
			}
			if (cardEl === at) {
				at = at.nextSibling;
			} else {
				this.listContainerEl.insertBefore(cardEl, at);
			}
		}
		this.setSelection(pruneQuickNoteSelection(notes.map(n => n.id), this.selection));

		const focusId = this.pendingFocusNoteId;
		this.lastCreatedNoteId = undefined;

		if (focusId) {
			const textarea = this.textareaById.get(focusId);
			if (textarea) {
				this.listContainerEl.scrollTop = 0;
				setTimeout(() => {
					textarea.focus();
				}, 0);
				this.pendingFocusNoteId = undefined;
			}
		}
	}

	private dropNoteCard(id: string): void {
		const shown = this.shownCards.get(id);
		if (shown) {
			this.shownCards.deleteAndDispose(id);
			this.textareaById.delete(id);
			this.voiceUiById.delete(id);
			this.cardElById.delete(id);
			shown.cardEl.remove();
		}
	}

	/** The card of a note: the one that is shown, with only what has changed, or a new one in its place. */
	private showNoteCard(note: IQuickNoteItem): HTMLElement {
		const signature = JSON.stringify([note.status, note.createdAt, note.link, (note.attachments ?? []).map(a => [a.id, a.kind, a.name, a.durationSeconds])]);
		const shown = this.shownCards.get(note.id);
		if (!shown || shown.note !== note || shown.signature !== signature) {
			const next = this.renderNoteCard(note, signature);
			if (shown) {
				shown.cardEl.replaceWith(next.cardEl);
			}
			this.shownCards.set(note.id, next);
			this.syncVoiceUiState(note.id);
			return next.cardEl;
		}
		const title = note.title ?? '';
		if (shown.titleInput.value !== title) {
			shown.titleInput.value = title;
		}
		const { textarea } = shown;
		if (textarea.value !== note.content) {
			const { selectionStart, selectionEnd } = textarea;
			textarea.value = note.content;
			if (textarea === textarea.ownerDocument.activeElement) {
				textarea.setSelectionRange(selectionStart, selectionEnd);
			}
			this.adjustTextareaHeight(textarea);
		}
		if (shown.row.signature !== this.convertRowSignature(note)) {
			const old = shown.row.el;
			const focused = old.ownerDocument.activeElement;
			// eslint-disable-next-line no-restricted-syntax
			const controlsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>('select, button')];
			const focusedIndex = controlsOf(old).findIndex(el => el === focused);
			this.drawConvertRow(shown.row, note);
			old.replaceWith(shown.row.el);
			if (focusedIndex >= 0) {
				controlsOf(shown.row.el)[focusedIndex]?.focus({ preventScroll: true });
			}
		}
		return shown.cardEl;
	}

	/** What a note becomes: its own choice, else the remembered default, else Task · To Do (UI-90). */
	private conversionShown(note: IQuickNoteItem, types: readonly IQuickNoteTicketType[] | undefined): IQuickNoteConversion | undefined {
		return note.conversion ?? (types ? defaultNoteConversion(this.quickNotesService.getDefaultConversion(), types) : undefined);
	}

	/** Everything the type / status row shows. */
	private convertRowSignature(note: IQuickNoteItem): string {
		const types = this.ensureTicketTypes();
		const conversion = this.conversionShown(note, types);
		const statuses = conversion?.kind === 'ticket' ? this.statusOptionsShown.get(conversion.ticketType.toLowerCase()) : undefined;
		return JSON.stringify([types?.map(t => [t.id, t.name]), note.conversion, conversion, statuses]);
	}

	private drawConvertRow(row: IShownConvertRow, note: IQuickNoteItem): void {
		row.store.clear();
		row.signature = this.convertRowSignature(note);
		const el = row.el = this.renderConvertRow(note, row.store);
		const conversion = this.conversionShown(note, this.ticketTypes);
		if (conversion?.kind === 'ticket' && !this.statusOptionsShown.has(conversion.ticketType.toLowerCase())) {
			// the row fills in the statuses itself when they arrive
			void this.statusOptionsOf(conversion.ticketType).then(() => {
				if (row.el === el) {
					row.signature = this.convertRowSignature(note);
				}
			}, () => { /* the row stays without statuses */ });
		}
	}

	private blobToDataUrl(blob: Blob): Promise<string> {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onloadend = () => resolve(String(reader.result || ''));
			reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
			reader.readAsDataURL(blob);
		});
	}

	private dataUrlToBlob(dataUrl: string, fallbackMime = 'application/octet-stream'): Blob {
		const commaIdx = dataUrl.indexOf(',');
		if (commaIdx === -1) {
			return new Blob([], { type: fallbackMime });
		}
		const header = dataUrl.substring(0, commaIdx);
		const b64 = dataUrl.substring(commaIdx + 1);
		const mimeMatch = header.match(/data:([^;]+)/i);
		const mime = (mimeMatch ? mimeMatch[1] : '') || fallbackMime;
		const bstr = atob(b64);
		const u8arr = new Uint8Array(bstr.length);
		for (let i = 0; i < bstr.length; i++) {
			u8arr[i] = bstr.charCodeAt(i);
		}
		return new Blob([u8arr], { type: mime });
	}

	private stopActiveAudio(): void {
		if (this.activeAudioEl) {
			try {
				this.activeAudioEl.onended = null;
				this.activeAudioEl.onerror = null;
				this.activeAudioEl.pause();
				this.activeAudioEl.currentTime = 0;
			} catch { }
			this.activeAudioEl = undefined;
		}
		if (this.activeAudioBlobUrl) {
			try {
				URL.revokeObjectURL(this.activeAudioBlobUrl);
			} catch { }
			this.activeAudioBlobUrl = undefined;
		}
		if (this.activeAudioChipEl) {
			this.activeAudioChipEl.classList.remove('playing');
			this.activeAudioChipEl = undefined;
		}
		this.activeAudioAttachmentId = undefined;
	}

	private togglePlayAudioAttachment(attachment: IQuickNoteAttachment, chipEl: HTMLElement): void {
		if (this.activeAudioAttachmentId === attachment.id) {
			this.stopActiveAudio();
			return;
		}
		this.stopActiveAudio();
		try {
			const blob = this.dataUrlToBlob(attachment.dataUrl, attachment.mimeType || 'audio/webm');
			const blobUrl = URL.createObjectURL(blob);
			const audio = new Audio(blobUrl);
			this.activeAudioEl = audio;
			this.activeAudioBlobUrl = blobUrl;
			this.activeAudioAttachmentId = attachment.id;
			this.activeAudioChipEl = chipEl;
			chipEl.classList.add('playing');
			audio.onended = () => this.stopActiveAudio();
			audio.onerror = () => {
				this.notificationService.error(localize('quickNotes.audioPlayError', "Unable to play recorded voice clip."));
				this.stopActiveAudio();
			};
			void audio.play().catch(err => {
				this.notificationService.error(localize('quickNotes.audioPlayErrorDetail', "Voice playback error: {0}", err?.message || String(err)));
				this.stopActiveAudio();
			});
		} catch (err) {
			this.notificationService.error(localize('quickNotes.audioPlayErrorDetail', "Voice playback error: {0}", (err as Error | undefined)?.message || String(err)));
			this.stopActiveAudio();
		}
	}

	private async attachFilesToNote(noteId: string, files: Iterable<File>): Promise<number> {
		let added = 0;
		for (const file of files) {
			if (!file) {
				continue;
			}
			const mime = (file.type || '').toLowerCase();
			const isImage = mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name || '');
			const isAudio = mime.startsWith('audio/') || /\.(webm|mp3|wav|m4a|ogg|aac)$/i.test(file.name || '');
			if (!isImage && !isAudio) {
				continue;
			}
			try {
				const dataUrl = await this.blobToDataUrl(file);
				if (dataUrl) {
					this.quickNotesService.addAttachment(noteId, {
						kind: isImage ? 'image' : 'audio',
						name: file.name || (isImage ? 'Screenshot.png' : 'Voice.webm'),
						mimeType: mime || (isImage ? 'image/png' : 'audio/webm'),
						dataUrl
					});
					added++;
				}
			} catch {
				// Ignore unreadable dropped file
			}
		}
		return added;
	}

	private openImagePreviewModal(attachment: IQuickNoteAttachment): void {
		const overlay = document.createElement('div');
		overlay.className = 'quick-note-image-lightbox';
		const img = document.createElement('img');
		img.src = attachment.dataUrl;
		img.alt = attachment.name || 'Image attachment';
		overlay.appendChild(img);

		const close = () => {
			overlay.remove();
			mainWindow.removeEventListener('keydown', onKeyDown, true);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				close();
			}
		};
		overlay.addEventListener('click', close);
		mainWindow.addEventListener('keydown', onKeyDown, true);
		overlayHostOf(mainWindow).appendChild(overlay);
	}

	/** UI-90: whether the type / status row of a note is open (the convert icon in the header toggles it). */
	private isConvertRowOpen(note: IQuickNoteItem): boolean {
		return this.convertRowOpenById.get(note.id) ?? !!note.link;
	}

	/**
	 * UI-90: the type / status row under the header (toggled by the convert icon): the type to convert to (ticket types
	 * from the templates, or File), then the status of that type (from its template) or the file format, and the link
	 * to the ticket / file the note was converted to.
	 */
	private renderConvertRow(note: IQuickNoteItem, store: DisposableStore): HTMLElement {
		const bar = $('.quick-note-convert-bar');
		bar.classList.toggle('is-collapsed', !this.isConvertRowOpen(note));

		const types = this.ensureTicketTypes();
		// UI-90: a note without a type of its own shows (and is converted with) the remembered default, else Task · To Do
		const own = note.conversion;
		const conversion = this.conversionShown(note, types);

		const typeSelect = $<HTMLSelectElement>('select.quick-note-type-select', {
			'aria-label': localize('quickNotes.convertTo', "Convert to"),
			title: localize('quickNotes.convertToTitle', "Convert to: the ticket type (or file) this note becomes when you drag it to the Workspaces tree")
		});
		const addOption = (parent: HTMLElement, value: string, label: string, selected: boolean) => {
			const opt = append(parent, $('option', { value }, label)) as HTMLOptionElement;
			opt.selected = selected;
		};
		if (!conversion) {
			// no ticket type at all (or still loading)
			addOption(typeSelect, '', localize('quickNotes.convertToPlaceholder', "Convert to..."), true);
		}
		const ticketGroup = append(typeSelect, $('optgroup', { label: localize('quickNotes.ticketTypes', "Ticket types") }));
		const selectedTicketType = conversion?.kind === 'ticket' ? conversion.ticketType : undefined;
		for (const t of types ?? []) {
			addOption(ticketGroup, t.id, t.name, !!selectedTicketType && t.id.toLowerCase() === selectedTicketType.toLowerCase());
		}
		if (selectedTicketType && !(types ?? []).some(t => t.id.toLowerCase() === selectedTicketType.toLowerCase())) {
			addOption(ticketGroup, selectedTicketType, selectedTicketType, true);
		}
		const fileGroup = append(typeSelect, $('optgroup', { label: localize('quickNotes.fileGroup', "File") }));
		addOption(fileGroup, FILE_CONVERSION_VALUE, localize('quickNotes.fileOption', "File"), conversion?.kind === 'file');
		append(bar, accSelectWrap(typeSelect)).classList.add('quick-note-type-wrap');

		const apply = (next: IQuickNoteConversion | undefined) => this.quickNotesService.setNoteConversion(note.id, next);
		store.add(addDisposableListener(typeSelect, EventType.CHANGE, async () => {
			const value = typeSelect.value;
			if (!value) {
				apply(undefined);
			} else if (value === FILE_CONVERSION_VALUE) {
				apply({ kind: 'file', format: 'md' });
			} else {
				const options = await this.statusOptionsOf(value);
				apply({ kind: 'ticket', ticketType: value, status: pickDefaultTicketStatus(options) });
			}
		}));

		if (conversion?.kind === 'ticket') {
			const statusSelect = $<HTMLSelectElement>('select.quick-note-ticket-status-select', {
				'aria-label': localize('quickNotes.ticketStatus', "Ticket status"),
				title: localize('quickNotes.ticketStatusTitle', "Status of the new ticket (the statuses of its template)")
			});
			if (conversion.status) {
				addOption(statusSelect, conversion.status, conversion.status, true);
			}
			append(bar, accSelectWrap(statusSelect)).classList.add('quick-note-status-wrap');
			void this.statusOptionsOf(conversion.ticketType).then(options => {
				if (!statusSelect.isConnected) {
					return;
				}
				const chosen = pickDefaultTicketStatus(options, conversion.status);
				clearNode(statusSelect);
				for (const o of options) {
					addOption(statusSelect, o.status, o.status, o.status === chosen);
				}
				// only the note's own choice is stored; the default stays a default (it follows Default Conversion)
				if (own && chosen && chosen !== conversion.status) {
					apply({ ...conversion, status: chosen });
				}
			});
			store.add(addDisposableListener(statusSelect, EventType.CHANGE, () => {
				apply({ kind: 'ticket', ticketType: conversion.ticketType, status: statusSelect.value || undefined });
			}));
		} else if (conversion?.kind === 'file') {
			const formatSelect = $<HTMLSelectElement>('select.quick-note-format-select', {
				'aria-label': localize('quickNotes.fileFormat', "File format"),
				title: localize('quickNotes.fileFormatTitle', "Format of the new file")
			});
			for (const format of ['md', 'txt'] as const) {
				addOption(formatSelect, format, FILE_FORMAT_LABELS[format], conversion.format === format);
			}
			append(bar, accSelectWrap(formatSelect)).classList.add('quick-note-format-wrap');
			store.add(addDisposableListener(formatSelect, EventType.CHANGE, () => {
				apply({ kind: 'file', format: formatSelect.value as QuickNoteFileFormat });
			}));
		} else {
			// UI-90: the second dropdown is always there (as in the design); it lists the statuses once a type is chosen
			const statusSelect = $<HTMLSelectElement>('select.quick-note-ticket-status-select', {
				'aria-label': localize('quickNotes.ticketStatus', "Ticket status"),
				title: localize('quickNotes.statusAfterType', "Choose a type first: the statuses come from its template"),
				disabled: 'true'
			});
			addOption(statusSelect, '', localize('quickNotes.statusPlaceholder', "Status"), true);
			append(bar, accSelectWrap(statusSelect)).classList.add('quick-note-status-wrap');
		}

		const link = note.link;
		if (link) {
			const linkBtn = append(bar, $('button.quick-note-link-chip', {
				type: 'button',
				title: link.kind === 'ticket'
					? localize('quickNotes.linkTicketTitle', "Linked to ticket {0}: click to show it in the Workspaces tree", link.label)
					: localize('quickNotes.linkFileTitle', "Linked to file {0}: click to open it", link.label)
			}));
			append(linkBtn, $('span' + ThemeIcon.asCSSSelector(link.kind === 'ticket' ? Codicon.link : Codicon.file)));
			append(linkBtn, $('span.quick-note-link-text', undefined, link.label));
			store.add(addDisposableListener(linkBtn, EventType.CLICK, e => {
				e.preventDefault();
				e.stopPropagation();
				void this.conversionService.openLink(link);
			}));
		}
		return bar;
	}

	/** UI-90: the "Title (optional)" line with the Polish icon at its right end (the top right of the text area). */
	private renderTitleRow(cardEl: HTMLElement, note: IQuickNoteItem, store: DisposableStore): HTMLInputElement {
		const row = append(cardEl, $('.quick-note-title-row'));
		const titleInput = append(row, $('input.quick-note-title-input', {
			type: 'text',
			placeholder: localize('quickNotes.titlePlaceholder', "Title (optional)"),
			'aria-label': localize('quickNotes.titleAria', "Note title"),
			spellcheck: 'false'
		})) as HTMLInputElement;
		titleInput.value = note.title ?? '';
		store.add(addDisposableListener(titleInput, EventType.INPUT, () => {
			this.quickNotesService.updateNoteTitle(note.id, titleInput.value);
		}));

		const polishTitle = localize('quickNotes.polishTitle', "Polish: rewrite the note as clear written text with your Default Model (you review it before it replaces the text)");
		const polishBtn = append(row, $('button.quick-note-action-btn.quick-note-polish-btn', { type: 'button', title: polishTitle, 'aria-label': polishTitle }));
		// the glyph of the design (lines with a turning arrow: the text is rewritten)
		append(polishBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.debugRestartFrame)));
		store.add(addDisposableListener(polishBtn, EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			void this.conversionService.polishNote(note.id);
		}));
		return titleInput;
	}

	private renderNoteCard(note: IQuickNoteItem, signature: string): IShownNoteCard {
		const store = new DisposableStore();
		const isNew = this.lastCreatedNoteId === note.id;
		const cardEl = $(isNew ? '.quick-note-card.is-new' : '.quick-note-card', { role: 'listitem' });
		cardEl.classList.add(`status-${note.status ?? 'todo'}`);
		this.cardElById.set(note.id, cardEl);
		this.registerCardSelection(cardEl, note.id, store);

		// Hidden file picker for "Add Image..." menu action
		const hiddenFileInput = append(cardEl, $('input', {
			type: 'file',
			accept: 'image/*,audio/*',
			multiple: 'true',
			style: 'display: none;'
		})) as HTMLInputElement;
		store.add(addDisposableListener(hiddenFileInput, EventType.CHANGE, async () => {
			if (hiddenFileInput.files && hiddenFileInput.files.length > 0) {
				await this.attachFilesToNote(note.id, Array.from(hiddenFileInput.files));
				hiddenFileInput.value = '';
			}
		}));

		// Drag & Drop support for macOS screenshots / images / audio files directly onto the note card
		store.add(addDisposableListener(cardEl, EventType.DRAG_OVER, (e: DragEvent) => {
			if (e.dataTransfer && (e.dataTransfer.types.includes('Files') || Array.from(e.dataTransfer.items || []).some(i => i.kind === 'file'))) {
				e.preventDefault();
				e.stopPropagation();
				e.dataTransfer.dropEffect = 'copy';
				cardEl.classList.add('drag-over');
			}
		}));
		store.add(addDisposableListener(cardEl, EventType.DRAG_LEAVE, (e: DragEvent) => {
			if (!cardEl.contains(e.relatedTarget as Node | null)) {
				cardEl.classList.remove('drag-over');
			}
		}));
		store.add(addDisposableListener(cardEl, EventType.DROP, async (e: DragEvent) => {
			cardEl.classList.remove('drag-over');
			const dt = e.dataTransfer;
			if (!dt || !dt.files || dt.files.length === 0) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			await this.attachFilesToNote(note.id, Array.from(dt.files));
		}));

		const headerEl = append(cardEl, $('.quick-note-card-header'));
		const headerLeftEl = append(headerEl, $('.quick-note-header-left'));

		// UI-88: the header is the drag handle: drop the card on the Workspaces tree to create a ticket / file there
		headerEl.draggable = true;
		headerEl.title = localize('quickNotes.dragHint', "Drag to a workspace, ticket or folder in the Workspaces tree to create a ticket or file there");
		append(headerLeftEl, $('span.quick-note-drag-handle' + ThemeIcon.asCSSSelector(Codicon.gripper), { 'aria-hidden': 'true' }));
		store.add(addDisposableListener(headerEl, EventType.DRAG_START, (e: DragEvent) => {
			if (!e.dataTransfer) {
				return;
			}
			e.dataTransfer.setData(QUICK_NOTE_DRAG_MIME, note.id);
			e.dataTransfer.effectAllowed = 'copy';
			cardEl.classList.add('is-dragging');
		}));
		store.add(addDisposableListener(headerEl, EventType.DRAG_END, () => {
			cardEl.classList.remove('is-dragging');
		}));

		// Compact Status Colored Dot (click to expand To Do / In Progress / Done menu)
		const currentStatus: QuickNoteStatus = note.status ?? 'todo';
		const statusLabelMap: Record<QuickNoteStatus, string> = {
			todo: localize('quickNotes.status.todo', "To Do"),
			inProgress: localize('quickNotes.status.inProgress', "In Progress"),
			done: localize('quickNotes.status.done', "Done"),
			archived: localize('quickNotes.status.archived', "Archived")
		};
		const statusDotBtn = append(headerLeftEl, $('button.quick-note-status-dot-btn', {
			type: 'button',
			title: localize('quickNotes.statusDotTitle', "Status: {0} (Click to change)", statusLabelMap[currentStatus]),
			'aria-label': localize('quickNotes.statusDotTitle', "Status: {0} (Click to change)", statusLabelMap[currentStatus])
		})) as HTMLButtonElement;
		// UI-90: the dot only (as in the design); the status name is in its tooltip and the menu
		statusDotBtn.dataset.status = currentStatus;
		append(statusDotBtn, $(`span.quick-note-status-dot.status-${currentStatus}`));

		store.add(addDisposableListener(statusDotBtn, EventType.CLICK, (e: MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			accShowMenu(statusDotBtn, QUICK_NOTE_STATUSES.map(st => ({
				id: `status-${st}`,
				label: statusLabelMap[st],
				icon: st === currentStatus ? Codicon.check : undefined,
				run: () => this.quickNotesService.updateNoteStatus(note.id, st)
			})));
		}));

		const tsParts = this.getTimestampParts(note.createdAt);
		const metaEl = append(headerLeftEl, $('.quick-note-meta', { title: tsParts.full }));
		append(metaEl, $('span.qn-ts-year', {}, tsParts.year));
		append(metaEl, $('span.qn-ts-md', {}, tsParts.monthDay));
		append(metaEl, $('span.qn-ts-time', {}, tsParts.time));

		const actionsEl = append(headerEl, $('.quick-note-actions'));

		// UI-90: convert icon: opens / closes the type / status row under the header
		const convertBtn = append(actionsEl, $('button.quick-note-action-btn.convert-btn', { type: 'button' })) as HTMLButtonElement;
		append(convertBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.arrowSwap)));
		const syncConvertBtn = (open: boolean) => {
			const label = open
				? localize('quickNotes.hideConvert', "Hide type and status")
				: localize('quickNotes.showConvert', "Convert to: choose the ticket type and status (or File)");
			convertBtn.classList.toggle('is-active', open);
			convertBtn.setAttribute('aria-pressed', String(open));
			convertBtn.title = note.link ? `${label}\n${localize('quickNotes.linkedTo', "Linked to {0}", note.link.label)}` : label;
			convertBtn.setAttribute('aria-label', label);
		};
		syncConvertBtn(this.isConvertRowOpen(note));

		// Copy button (copies text + all image/audio attachments)
		const copyBtn = append(actionsEl, $('button.quick-note-action-btn.copy-btn', {
			type: 'button',
			title: localize('quickNotes.copyNoteAll', "Copy note (text + attachments)"),
			'aria-label': localize('quickNotes.copyNoteAll', "Copy note (text + attachments)")
		}));
		const copyIcon = append(copyBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.copy)));

		let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
		store.add({
			dispose: () => {
				if (copyResetTimer !== undefined) {
					clearTimeout(copyResetTimer);
				}
			}
		});

		store.add(addDisposableListener(copyBtn, EventType.CLICK, async () => {
			const atts = (note.attachments || []).map(a => ({
				kind: a.kind,
				name: a.name,
				mimeType: a.mimeType,
				dataUrl: a.dataUrl,
				durationSeconds: a.durationSeconds
			}));
			QuickNotesPane.copiedNotePayload = {
				text: note.content || '',
				attachments: atts
			};
			await this.clipboardService.writeText(note.content || '');
			// Also write first image to OS clipboard if available for pasting into external apps
			const firstImg = atts.find(a => a.kind === 'image');
			if (firstImg && typeof navigator.clipboard?.write === 'function' && typeof mainWindow.ClipboardItem === 'function') {
				try {
					const imgBlob = this.dataUrlToBlob(firstImg.dataUrl, firstImg.mimeType || 'image/png');
					const itemPayload: Record<string, Blob> = {};
					if (imgBlob.type === 'image/png') {
						itemPayload['image/png'] = imgBlob;
					}
					if (note.content) {
						itemPayload['text/plain'] = new Blob([note.content], { type: 'text/plain' });
					}
					if (Object.keys(itemPayload).length > 0) {
						await navigator.clipboard.write([new mainWindow.ClipboardItem(itemPayload)]);
					}
				} catch {
					// Fallback already succeeded via clipboardService.writeText
				}
			}
			copyBtn.classList.add('copied');
			copyIcon.className = ThemeIcon.asClassName(Codicon.check);
			if (copyResetTimer !== undefined) {
				clearTimeout(copyResetTimer);
			}
			copyResetTimer = setTimeout(() => {
				copyBtn.classList.remove('copied');
				copyIcon.className = ThemeIcon.asClassName(Codicon.copy);
				copyResetTimer = undefined;
			}, 1200);
		}));

		// Paste button (pastes text and/or images/attachments from OS clipboard or copied Quick Note)
		const pasteBtn = append(actionsEl, $('button.quick-note-action-btn.paste-btn', {
			type: 'button',
			title: localize('quickNotes.pasteNoteAll', "Paste text or image/attachments from clipboard"),
			'aria-label': localize('quickNotes.pasteNoteAll', "Paste text or image/attachments from clipboard")
		}));
		const pasteIcon = append(pasteBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.clippy)));

		let pasteResetTimer: ReturnType<typeof setTimeout> | undefined;
		store.add({
			dispose: () => {
				if (pasteResetTimer !== undefined) {
					clearTimeout(pasteResetTimer);
				}
			}
		});

		store.add(addDisposableListener(pasteBtn, EventType.MOUSE_DOWN, e => {
			e.preventDefault();
			e.stopPropagation();
			const ta = this.textareaById.get(note.id);
			if (ta && typeof ta.selectionStart === 'number' && typeof ta.selectionEnd === 'number') {
				this.lastSelectionById.set(note.id, { start: ta.selectionStart, end: ta.selectionEnd });
			}
		}));

		const insertTextAtCursor = (clipText: string) => {
			const ta = this.textareaById.get(note.id);
			const existing = ta ? ta.value : note.content;
			const savedSel = this.lastSelectionById.get(note.id);

			let start = (ta && ta.ownerDocument.activeElement === ta && typeof ta.selectionStart === 'number')
				? ta.selectionStart
				: (savedSel ? savedSel.start : existing.length);
			let end = (ta && ta.ownerDocument.activeElement === ta && typeof ta.selectionEnd === 'number')
				? ta.selectionEnd
				: (savedSel ? savedSel.end : existing.length);

			if (start < 0 || start > existing.length) { start = existing.length; }
			if (end < 0 || end > existing.length) { end = existing.length; }
			if (start > end) { const tmp = start; start = end; end = tmp; }

			const nextValue = existing.substring(0, start) + clipText + existing.substring(end);
			const newCursorPos = start + clipText.length;

			this.quickNotesService.updateNote(note.id, nextValue);
			this.lastSelectionById.set(note.id, { start: newCursorPos, end: newCursorPos });

			if (ta && ta.isConnected) {
				ta.value = nextValue;
				ta.selectionStart = newCursorPos;
				ta.selectionEnd = newCursorPos;
				this.adjustTextareaHeight(ta);
				ta.focus({ preventScroll: true });
			}
		};

		store.add(addDisposableListener(pasteBtn, EventType.CLICK, async () => {
			let pastedAnything = false;
			const clipText = await this.clipboardService.readText();
			const richPayload = QuickNotesPane.copiedNotePayload;

			// 1. If user copied a Quick Note (rich payload matches OS text), paste both text & all attachments
			if (richPayload && richPayload.attachments.length > 0 && (clipText || '') === richPayload.text) {
				if (richPayload.text) {
					insertTextAtCursor(richPayload.text);
					pastedAnything = true;
				}
				for (const att of richPayload.attachments) {
					this.quickNotesService.addAttachment(note.id, { ...att });
					pastedAnything = true;
				}
			} else {
				// 2. Check OS clipboard for pasted images (e.g. macOS screenshot)
				if (typeof navigator.clipboard?.read === 'function') {
					try {
						const clipItems = await navigator.clipboard.read();
						for (const item of clipItems) {
							const imgType = (item.types || []).find((t: string) => t.startsWith('image/'));
							if (imgType) {
								const blob: Blob = await item.getType(imgType);
								const dataUrl = await this.blobToDataUrl(blob);
								if (dataUrl) {
									this.quickNotesService.addAttachment(note.id, {
										kind: 'image',
										name: `Pasted Image.${imgType.split('/')[1] || 'png'}`,
										mimeType: imgType,
										dataUrl
									});
									pastedAnything = true;
								}
							}
						}
					} catch {
						// Clipboard image read not permitted or empty — fall back to text
					}
				}
				if (clipText) {
					insertTextAtCursor(clipText);
					pastedAnything = true;
				}
			}

			if (!pastedAnything) {
				return;
			}

			pasteBtn.classList.add('copied');
			pasteIcon.className = ThemeIcon.asClassName(Codicon.check);
			if (pasteResetTimer !== undefined) {
				clearTimeout(pasteResetTimer);
			}
			pasteResetTimer = setTimeout(() => {
				pasteBtn.classList.remove('copied');
				pasteIcon.className = ThemeIcon.asClassName(Codicon.clippy);
				pasteResetTimer = undefined;
			}, 1200);
		}));

		// More Actions Menu (...): UI-90 order: Duplicate, Convert to File, Add Image / Audio | Default Conversion, Keep Voice Audio | Delete
		const moreBtn = append(actionsEl, $('button.quick-note-action-btn.more-btn', {
			type: 'button',
			title: localize('quickNotes.moreActions', "More actions..."),
			'aria-label': localize('quickNotes.moreActions', "More actions...")
		})) as HTMLButtonElement;
		append(moreBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.ellipsis)));

		store.add(addDisposableListener(moreBtn, EventType.CLICK, (e: MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			const keepVoice = this.quickNotesService.getKeepVoiceAudio();
			const deleteIds = notesToDelete(this.noteOrder(), this.selection, note.id);
			// UI-90: the menu of the design; Polish and the type / status have direct controls on the card
			const items: IAccMenuItem[] = [
				{
					id: 'duplicate', label: localize('quickNotes.duplicate', "Duplicate Note"), icon: Codicon.files, run: () => {
						const copy = this.quickNotesService.duplicateNote(note.id);
						if (copy) {
							this.pendingFocusNoteId = copy.id;
						}
					}
				},
				{
					id: 'convert-file', label: localize('quickNotes.convertToFile', "Convert to File..."), icon: Codicon.arrowSwap,
					run: () => void this.conversionService.convertNote(note.id, undefined, { kind: 'file', format: note.conversion?.kind === 'file' ? note.conversion.format : 'md' })
				},
				{ id: 'add-attachment', label: localize('quickNotes.addAttachment', "Add Image / Audio..."), icon: Codicon.fileMedia, run: () => hiddenFileInput.click() },
				{ id: 'default-conversion', label: localize('quickNotes.defaultConversion', "Default Conversion..."), icon: Codicon.settings, separatorBefore: true, run: () => void this.conversionService.editDefaultConversion() },
				{ id: 'keep-voice', label: localize('quickNotes.keepVoiceAudio', "Keep Voice Audio"), icon: Codicon.mic, checked: keepVoice, run: () => this.quickNotesService.setKeepVoiceAudio(!this.quickNotesService.getKeepVoiceAudio()) },
				{
					// UI-88: on a selected card, every selected note (after one confirmation)
					id: 'delete', label: deleteNotesLabel(deleteIds.length), icon: Codicon.trash, separatorBefore: true, danger: true, run: () => void this.deleteNotesConfirmed(deleteIds)
				}
			];
			accShowMenu(moreBtn, items);
		}));

		const row: IShownConvertRow = { el: cardEl, signature: '', store: store.add(new DisposableStore()) };
		this.drawConvertRow(row, note);
		cardEl.appendChild(row.el);
		store.add(addDisposableListener(convertBtn, EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			const open = row.el.classList.contains('is-collapsed');
			this.convertRowOpenById.set(note.id, open);
			row.el.classList.toggle('is-collapsed', !open);
			syncConvertBtn(open);
		}));
		const titleInput = this.renderTitleRow(cardEl, note, store);

		// Editor area wrapper (textarea + attachments tray + voice microphone control)
		const editorWrap = append(cardEl, $('.quick-note-editor-wrap'));

		const textarea = append(editorWrap, $('textarea.quick-note-textarea', {
			placeholder: localize('quickNotes.placeholderRich', "Type, paste/drop images, or use the mic..."),
			spellcheck: 'false'
		})) as HTMLTextAreaElement;
		textarea.value = note.content;
		store.add(addDisposableListener(textarea, EventType.FOCUS, () => {
			this.lastFocusedNoteId = note.id;
		}));
		this.textareaById.set(note.id, textarea);

		const recordSelection = () => {
			if (typeof textarea.selectionStart === 'number' && typeof textarea.selectionEnd === 'number') {
				this.lastSelectionById.set(note.id, {
					start: textarea.selectionStart,
					end: textarea.selectionEnd
				});
			}
		};

		store.add(addDisposableListener(textarea, EventType.KEY_UP, recordSelection));
		store.add(addDisposableListener(textarea, EventType.MOUSE_UP, recordSelection));
		store.add(addDisposableListener(textarea, EventType.SELECT, recordSelection));

		// Support direct Cmd+V / Ctrl+V image pasting inside the textarea (Teams / ChatGPT style)
		store.add(addDisposableListener(textarea, 'paste', async (e: ClipboardEvent) => {
			const items = e.clipboardData?.items;
			if (!items) {
				return;
			}
			const imageFiles: File[] = [];
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (item.kind === 'file' && item.type.startsWith('image/')) {
					const f = item.getAsFile();
					if (f) {
						imageFiles.push(f);
					}
				}
			}
			if (imageFiles.length > 0) {
				e.preventDefault();
				await this.attachFilesToNote(note.id, imageFiles);
			}
		}));

		// Defer initial auto-height calculation until attached/laid out
		setTimeout(() => {
			if (textarea.isConnected) {
				this.adjustTextareaHeight(textarea);
			}
		}, 0);

		store.add(addDisposableListener(textarea, EventType.INPUT, () => {
			recordSelection();
			this.quickNotesService.updateNote(note.id, textarea.value);
			this.adjustTextareaHeight(textarea);
		}));

		// Compact Attachments Tray (images thumbnails + recorded audio chips)
		const attachments = Array.isArray(note.attachments) ? note.attachments : [];
		if (attachments.length > 0) {
			const trayEl = append(editorWrap, $('.quick-note-attachments'));
			for (const att of attachments) {
				if (att.kind === 'image') {
					const imgChip = append(trayEl, $('.quick-note-img-chip'));
					const imgEl = append(imgChip, $('img', {
						src: att.dataUrl,
						alt: att.name || 'Image',
						title: localize('quickNotes.clickPreviewImage', "{0} — Click to preview", att.name || 'Image')
					})) as HTMLImageElement;
					store.add(addDisposableListener(imgEl, EventType.CLICK, (e: MouseEvent) => {
						e.stopPropagation();
						this.openImagePreviewModal(att);
					}));
					const removeBtn = append(imgChip, $('button.quick-note-att-remove', {
						type: 'button',
						title: localize('quickNotes.removeAttachment', "Remove attachment")
					}));
					append(removeBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
					store.add(addDisposableListener(removeBtn, EventType.CLICK, (e: MouseEvent) => {
						e.stopPropagation();
						this.quickNotesService.removeAttachment(note.id, att.id);
					}));
				} else if (att.kind === 'audio') {
					const isPlaying = this.activeAudioAttachmentId === att.id;
					const audioChip = append(trayEl, $(`.quick-note-audio-chip${isPlaying ? '.playing' : ''}`));
					if (isPlaying) {
						this.activeAudioChipEl = audioChip;
					}
					const playBtn = append(audioChip, $('button.quick-note-audio-play-btn', {
						type: 'button',
						title: localize('quickNotes.playAudioClip', "Play / stop recorded voice clip")
					}));
					append(playBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.unmute)));
					const durText = append(playBtn, $('span.quick-note-audio-dur'));
					durText.textContent = this.formatRecordingDuration(att.durationSeconds || 0);
					store.add(addDisposableListener(playBtn, EventType.CLICK, (e: MouseEvent) => {
						e.stopPropagation();
						this.togglePlayAudioAttachment(att, audioChip);
					}));
					const removeBtn = append(audioChip, $('button.quick-note-att-remove-inline', {
						type: 'button',
						title: localize('quickNotes.removeVoiceClip', "Remove voice clip")
					}));
					append(removeBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
					store.add(addDisposableListener(removeBtn, EventType.CLICK, (e: MouseEvent) => {
						e.stopPropagation();
						if (this.activeAudioAttachmentId === att.id) {
							this.stopActiveAudio();
						}
						this.quickNotesService.removeAttachment(note.id, att.id);
					}));
				}
			}
		}

		// Voice recording bar inside editing area
		const voiceBar = append(editorWrap, $('.quick-note-voice-bar'));
		const statusEl = append(voiceBar, $('.quick-note-voice-status'));
		append(statusEl, $('span.quick-note-voice-dot'));
		const statusTextEl = append(statusEl, $('span'));

		const micBtn = append(voiceBar, $('button.quick-note-mic-btn', {
			type: 'button',
			title: localize('quickNotes.recordVoice', "Record voice input (Speech-to-Text)"),
			'aria-label': localize('quickNotes.recordVoice', "Record voice input (Speech-to-Text)")
		})) as HTMLButtonElement;
		const micIcon = append(micBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.mic)));

		this.voiceUiById.set(note.id, { micBtn, micIcon, statusEl, statusTextEl });

		// Preserve textarea selection when clicking the mic button
		store.add(addDisposableListener(micBtn, EventType.MOUSE_DOWN, e => {
			e.preventDefault();
			e.stopPropagation();
			recordSelection();
		}));

		store.add(addDisposableListener(micBtn, EventType.CLICK, e => {
			e.preventDefault();
			e.stopPropagation();
			void this.toggleVoiceRecording(note.id);
		}));
		return { note, signature, cardEl, titleInput, textarea, store, row, dispose: () => store.dispose() };
	}
}
