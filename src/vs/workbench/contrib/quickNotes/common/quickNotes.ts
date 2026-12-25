/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const QUICK_NOTES_CONTAINER_ID = 'workbench.view.quickNotes';
export const QUICK_NOTES_VIEW_ID = 'workbench.view.quickNotes.pane';

export const QUICK_NOTES_NEW_COMMAND_ID = 'workbench.action.quickNotes.newNote';
export const QUICK_NOTES_CLEAR_ALL_COMMAND_ID = 'workbench.action.quickNotes.clearAll';

export const QUICK_NOTES_DROP_ON_TARGET_COMMAND_ID = 'anyagent.quickNotes.dropOnWorkspaceTarget';

/**
 * UI-88: the data transfer type of a Quick Note card dragged out of the Quick Notes pane (the value is the note id).
 * The Workspaces tree accepts it on a workspace card, a ticket, a folder or a file row.
 */
export const QUICK_NOTE_DRAG_MIME = 'application/vnd.anyagent.quicknote';

/**
 * UI-88: the statuses of a note ("Doing" was renamed "In Progress"; stored `doing` values are migrated on load;
 * "Archived" keeps finished notes for the record).
 */
export type QuickNoteStatus = 'todo' | 'inProgress' | 'done' | 'archived';

/** UI-88: what a note becomes when it is dropped on the Workspaces tree. */
export type IQuickNoteConversion =
	| { readonly kind: 'ticket'; readonly ticketType: string; readonly status?: string }
	| { readonly kind: 'file'; readonly format: QuickNoteFileFormat };

export type QuickNoteFileFormat = 'md' | 'txt';

/** UI-88: the ticket or file a note was converted to (or restored from). */
export interface IQuickNoteLink {
	readonly kind: 'ticket' | 'file';
	/** URI string of the ticket folder or the file. */
	readonly uri: string;
	/** Ticket ID or file name. */
	readonly label: string;
}

/** UI-88: where a note was dropped in the Workspaces tree. */
export interface IQuickNoteDropTarget {
	/** URI string of the workspace folder, ticket folder, plain folder or file. */
	readonly uri: string;
	readonly kind: 'workspace' | 'ticket' | 'folder' | 'file';
	/** The ticket type of a ticket row. */
	readonly ticketType?: string;
	/** What the tree shows for it (ticket ID, workspace or file name). */
	readonly label: string;
}

export interface IQuickNoteAttachment {
	readonly id: string;
	readonly kind: 'image' | 'audio';
	readonly name?: string;
	readonly mimeType: string;
	readonly dataUrl: string;
	readonly durationSeconds?: number;
	readonly createdAt: number;
}

export interface IQuickNoteItem {
	readonly id: string;
	/** UI-88: optional title (used as the ticket title / file name when set). */
	title?: string;
	content: string;
	status?: QuickNoteStatus;
	/** UI-88: the conversion chosen on the card (none: the remembered default, else the dialog asks on drop). */
	conversion?: IQuickNoteConversion;
	/** UI-88: the ticket / file this note was converted to or restored from. */
	link?: IQuickNoteLink;
	attachments?: IQuickNoteAttachment[];
	readonly createdAt: number;
	updatedAt: number;
}

/**
 * UI-219: a note nothing was ever put into: no title, text, attachment, link or chosen conversion, still To Do.
 * New Note uses such a note again instead of adding another one.
 */
export function isBlankQuickNote(note: IQuickNoteItem): boolean {
	return !note.content.trim() && !note.title?.trim() && !note.attachments?.length && !note.link && !note.conversion
		&& (note.status ?? 'todo') === 'todo';
}

export const IQuickNotesService = createDecorator<IQuickNotesService>('quickNotesService');

export interface IQuickNotesService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeNotes: Event<void>;
	readonly onDidCreateNote: Event<IQuickNoteItem>;

	getNotes(): readonly IQuickNoteItem[];
	createNote(initialContent?: string, init?: { readonly title?: string; readonly link?: IQuickNoteLink }): IQuickNoteItem;
	/**
	 * UI-219: the note New Note opens: the newest blank note, moved to the top with the time of now, else a new one.
	 * `isBusy`: a blank note that is about to get text (being recorded or transcribed) is not used again.
	 */
	openBlankNote(isBusy?: (id: string) => boolean): IQuickNoteItem;
	/** UI-88: a copy of the note (title, content, status, conversion, attachments; not its link) placed right below it. */
	duplicateNote(id: string): IQuickNoteItem | undefined;
	/** `refresh`: re-render the cards (a change made outside the card's text box, e.g. Polish > Replace). */
	updateNote(id: string, content: string, refresh?: boolean): void;
	updateNoteTitle(id: string, title: string): void;
	updateNoteStatus(id: string, status: QuickNoteStatus): void;
	/** UI-88: sets (or clears with undefined) the conversion chosen on the card. */
	setNoteConversion(id: string, conversion: IQuickNoteConversion | undefined): void;
	setNoteLink(id: string, link: IQuickNoteLink | undefined): void;
	/** UI-88: the remembered conversion of the signed-in user (undefined: none). */
	getDefaultConversion(): IQuickNoteConversion | undefined;
	setDefaultConversion(conversion: IQuickNoteConversion | undefined): void;
	/** UI-88: the user chose "Don't Ask Again" for the remember prompt. */
	getRememberPromptSuppressed(): boolean;
	setRememberPromptSuppressed(suppressed: boolean): void;
	addAttachment(noteId: string, attachment: Omit<IQuickNoteAttachment, 'id' | 'createdAt'>): IQuickNoteAttachment | undefined;
	removeAttachment(noteId: string, attachmentId: string): void;
	getKeepVoiceAudio(): boolean;
	setKeepVoiceAudio(keep: boolean): void;
	deleteNote(id: string): void;
	/** UI-88: deletes several notes at once (one change event). */
	deleteNotes(ids: readonly string[]): void;
	clearAllNotes(): void;
}
