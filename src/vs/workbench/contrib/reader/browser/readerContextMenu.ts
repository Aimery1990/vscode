/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Action, Separator } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { basename } from '../../../../base/common/resources.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IQuickNotesConversionService } from '../../quickNotes/browser/quickNotesConversionService.js';
import { orderSelectionTicketTypes } from '../../quickNotes/common/selectionTicket.js';
import { revealResourceInPane } from '../../workspacesExplorer/browser/workspaceRevealInPane.js';
import { buildAskAiPrompt, makeNoteTitle } from '../common/reader.js';
import { IReaderSelectionContext } from './readerDocumentView.js';
import { ReaderChatHost } from './readerChatHost.js';
import { ReaderTts } from './readerTts.js';
import { IReaderContextMenuService } from './readerWidget.js';

/**
 * UI-178 Reader: the right-click menu of a text selection (document, note detail or chat):
 * Ask AI (the quote goes into the embedded chat), Make note (a Note child ticket of the current
 * ticket; the title can be edited first and the notes list refreshes right after), Read aloud
 * (default voice, audio saved under attachments/reader-audio/ and played in the card) and
 * Make ticket... (a ticket of any workspace template type; cancelling the type picker makes
 * nothing at all).
 */

/** Everything a selection menu needs to know (plus the widget parts it acts on). */
export interface IReaderMenuHost {
	readonly ticketFolder: URI;
	readonly chatHost: ReaderChatHost;
	readonly tts: ReaderTts;
	/** Refreshes the notes list (called right after a note was made, B5). */
	readonly refreshNotes?: () => void;
	/** The latest chat answer, for "Add to note" (B6); undefined when the chat has no answer. */
	readonly latestChatAnswer?: () => string | undefined;
}

interface ITypeItem extends IQuickPickItem {
	readonly typeId: string;
}

/** Shows the Reader selection menu at `x` / `y` (plain menu, codicons only). */
export class ReaderContextMenu implements IReaderContextMenuService {


	declare readonly _serviceBrand: undefined;

	constructor(
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IQuickNotesConversionService private readonly conversionService: IQuickNotesConversionService,
		@IViewsService private readonly viewsService: IViewsService
	) { }

	/** The menu of one selection; `host` is the widget that owns the menu. */
	show(context: IReaderSelectionContext, host: IReaderMenuHost, x: number, y: number): void {
		const text = context.text;
		const items: Array<Action | Separator> = [
			new Action('reader.askAi', 'Ask AI', ThemeIcon.asClassName(Codicon.sparkle), true, async () => {
				host.chatHost.askAi(buildAskAiPrompt(text, context.fileName, context.page));
			}),
			new Separator(),
			new Action('reader.makeNote', 'Make note', ThemeIcon.asClassName(Codicon.note), true, async () => {
				await this.makeNote(context, host.ticketFolder, text, host);
			}),
			new Action('reader.readAloud', 'Read aloud', ThemeIcon.asClassName(Codicon.play), true, async () => {
				await host.tts.readAloud(text, context.fileName);
			})
		];
		// B6: a chat selection can also append the latest chat answer to one note
		const latestAnswer = host.latestChatAnswer?.();
		if (context.place === 'chat' && latestAnswer) {
			items.push(new Separator());
			items.push(new Action('reader.addToNote', 'Add to note', ThemeIcon.asClassName(Codicon.add), true, async () => {
				await this.addToNote(context, host.ticketFolder, text, latestAnswer!);
			}));
		}
		items.push(new Separator());
		items.push(new Action('reader.makeTicket', 'Make ticket...', ThemeIcon.asClassName(Codicon.newFile), true, async () => {
			await this.makeTicket(context, host.ticketFolder, text);
		}));
		this.contextMenuService.showContextMenu({
			getAnchor: () => ({ x, y }),
			getActions: () => items
		});
	}

	/**
	 * Makes a Note child ticket of the current ticket from the selection (B5). The note is made with
	 * the suggested title right away (Esc on the title input keeps that title, so nothing is lost),
	 * and the notes list refreshes right after the note exists.
	 */
	private async makeNote(context: IReaderSelectionContext, ticketFolder: URI, text: string, host: IReaderMenuHost): Promise<void> {
		try {
			const suggested = makeNoteTitle(text);
			// the title can be changed before the note is made (B5); Esc keeps the suggested title
			const edited = await this.quickInputService.input({
				value: suggested,
				prompt: 'Title of the new note (edit if you like, or press Enter to keep it):',
				title: 'Make note',
				placeHolder: suggested
			});
			const title = (edited ?? '').trim() || suggested;
			const types = await this.conversionService.getTicketTypes(undefined).catch(() => []);
			const noteType = types.find(t => t.id.toLowerCase() === 'note') ?? types[0];
			const result = await this.conversionService.createTicketFromText({
				parent: ticketFolder,
				ticketType: noteType?.id ?? 'note',
				title,
				description: noteDescription(text, context.fileName, context.page),
				userRequest: 'Make a reading note from text selected in the Reader component.',
				sourceLabel: `the Reader document${context.fileName ? ` "${context.fileName}"` : ''}`,
				parentLabel: basename(ticketFolder)
			});
			host.refreshNotes?.(); // B5: the notes list shows the new note right away
			this.notifyOpenedTicket(`Note ${result.ticketId} created under this ticket.`, result.folder);
		} catch (err) {
			this.notificationService.error(`Could not make the note. Original error: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/**
	 * B6: appends a chat answer to a note: the selected chat text becomes the quote of a new note
	 * whose description ends with the answer, so the note carries both the question context and the answer.
	 */
	private async addToNote(context: IReaderSelectionContext, ticketFolder: URI, selectedText: string, answer: string): Promise<string | undefined> {
		try {
			const types = await this.conversionService.getTicketTypes(undefined).catch(() => []);
			const noteType = types.find(t => t.id.toLowerCase() === 'note') ?? types[0];
			const description = `${buildAskAiPrompt(selectedText, context.fileName, context.page).replace(/\n+$/, '')}\n\n## Answer from the chat\n\n${answer.trim()}\n\n## My notes\n`;
			const result = await this.conversionService.createTicketFromText({
				parent: ticketFolder,
				ticketType: noteType?.id ?? 'note',
				title: makeNoteTitle(selectedText),
				description,
				userRequest: 'Add a chat answer to a note from the Reader component.',
				sourceLabel: `the Reader chat${context.fileName ? ` with "${context.fileName}"` : ''}`,
				parentLabel: basename(ticketFolder)
			});
			this.notificationService.info(`Note ${result.ticketId} created with the chat answer.`);
			return result.ticketId;
		} catch (err) {
			this.notificationService.error(`Could not add the answer to a note. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return undefined;
		}
	}

	/** Builds a note from a chat answer without a context menu (ticket DEMOW-0122 dev hook); the created ticket id. */
	async addAnswerToNote(selectedText: string, answer: string, ticketFolder: URI): Promise<string | undefined> {
		return this.addToNote({ place: 'chat', text: selectedText }, ticketFolder, selectedText, answer);
	}

	/** Makes a ticket of a workspace template type from the selection (quick pick of the types). */
	private async makeTicket(context: IReaderSelectionContext, ticketFolder: URI, text: string): Promise<void> {
		try {
			const types = await this.conversionService.getTicketTypes(undefined).catch(() => []);
			const ordered = orderSelectionTicketTypes(types.map((t: { id: string; name: string }) => ({ id: t.id, name: t.name })));
			if (!ordered.length) {
				this.notificationService.error('Make ticket needs at least one ticket type in the workspace templates.');
				return;
			}
			const picked = await this.quickInputService.pick(
				ordered.map((t): ITypeItem => ({ label: t.name, description: t.id, typeId: t.id })),
				{ placeHolder: `New ticket of which type? Selected: "${text.slice(0, 40)}${text.length > 40 ? '...' : ''}"` }
			);
			// A4: Esc in the type picker cancels the whole action - no ticket is made
			if (!picked) {
				return;
			}
			const typeId = picked.typeId;
			const result = await this.conversionService.createTicketFromText({
				parent: ticketFolder,
				ticketType: typeId,
				title: makeNoteTitle(text),
				description: text,
				userRequest: 'Make a ticket from text selected in the Reader component.',
				sourceLabel: `the Reader document${context.fileName ? ` "${context.fileName}"` : ''}`,
				parentLabel: basename(ticketFolder)
			});
			// B7: the notification carries a button that opens the new ticket
			this.notifyOpenedTicket(`Ticket ${result.ticketId} created under this ticket.`, result.folder);
		} catch (err) {
			this.notificationService.error(`Could not make the ticket. Original error: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/** A notification with an Open button that reveals the new ticket in the Workspaces tree (B7). */
	private notifyOpenedTicket(message: string, folder: URI): void {
		this.notificationService.notify({
			severity: Severity.Info,
			message,
			actions: {
				primary: [new Action('reader.openTicket', 'Open', ThemeIcon.asClassName(Codicon.book), true, async () => {
					await revealResourceInPane(this.viewsService, folder);
				})]
			}
		});
	}
}

/** The note description: the quote with its source line, then an empty "My notes" section. */
export function noteDescription(text: string, fileName?: string, page?: number): string {
	const quote = buildAskAiPrompt(text, fileName, page).replace(/\n+$/, '');
	return `${quote}\n\n## My notes\n`;
}