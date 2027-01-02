/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Action, Separator } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, relativePath } from '../../../../base/common/resources.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { IQuickNotesConversionService } from '../../quickNotes/browser/quickNotesConversionService.js';
import { BUILT_IN_DEFAULT_TICKET_TYPE } from '../../quickNotes/common/quickNotesConversion.js';
import { revealResourceInPane } from '../../workspacesExplorer/browser/workspaceRevealInPane.js';
import { buildAskAiPrompt, makeNoteTitle } from '../common/reader.js';
import { IReaderNoteEntry, TICKET_FILE_CANDIDATES, readNoteChildren, readNoteBodyText, addDescriptionLine, answerSection, noteDescription, chatNoteDescription, chatNoteTitle } from '../common/readerNotes.js';
import { IPickedChatMessage } from '../../centeredChat/common/readerChatPick.js';
import { TicketDataEngine } from '../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { encodeTicketDescription, replaceTicketReadmeDescription } from '../../workspacesExplorer/common/ticketDescription.js';
import { IReaderSelectionContext } from './readerDocumentView.js';
import { ReaderChatHost } from './readerChatHost.js';
import { ReaderTts } from './readerTts.js';
import { IReaderContextMenuService } from './readerWidget.js';
// DEMOW-0159 card 8: the four actions of a website selection (a type only, so this file stays free of the browser layer)
import type { ReaderWebsiteAction } from './readerWebsiteView.js';

/**
 * UI-178 Reader: the right-click menu of a text selection (document, note detail or chat):
 * Ask AI (the quote goes into the embedded chat), Make note (a Note child ticket of the current
 * ticket; the title can be edited first and the notes list refreshes right after), Read aloud
 * (the speech model and voice the card's settings picked, or the Settings Speech Model, audio saved
 * under attachments/reader-audio/ and played in the card) and Make ticket... (DEMOW-0159: a ticket of
 * the type the card's settings picked - Task by default - is built directly; no type picker opens;
 * when that type was deleted from the workspace, one plain sentence says so and where to pick a new one).
 */

/** Everything a selection menu needs to know (plus the widget parts it acts on). */
export interface IReaderMenuHost {
	readonly ticketFolder: URI;
	readonly fileService: IFileService;
	readonly chatHost: ReaderChatHost;
	readonly tts: ReaderTts;
	/** Refreshes the notes list (called right after a note was made, B5). */
	readonly refreshNotes?: () => void;
	/** The latest chat answer, for "Add to note" (B6); undefined when the chat has no answer. */
	readonly latestChatAnswer?: () => string | undefined;
	/**
	 * DEMOW-0159: the card's "Make ticket creates" setting. Make ticket builds this type directly (no type picker
	 * opens); undefined or blank: the built-in task type is used.
	 */
	readonly makeTicketType?: () => string | undefined;
}

/** Shows the Reader selection menu at `x` / `y` (plain menu, codicons only). */
export class ReaderContextMenu implements IReaderContextMenuService {


	declare readonly _serviceBrand: undefined;

	constructor(
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IQuickNotesConversionService private readonly conversionService: IQuickNotesConversionService,
		@IViewsService private readonly viewsService: IViewsService,
		@IEditorService private readonly editorService: IEditorService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService
	) { }

	/** The menu of one selection; `host` is the widget that owns the menu. */
	show(context: IReaderSelectionContext, host: IReaderMenuHost, x: number, y: number): void {
		const text = context.text;
		// the actions of this menu are Disposables; the store keeps them so they are disposed when the
		// menu closes (DEMOW-0134: an action left undisposed is reported as a leaked disposable by the
		// disposable tracker, which shows up as a console warning on every right-click)
		const menuStore = new DisposableStore();
		const items: Array<Action | Separator> = [
			menuStore.add(new Action('reader.askAi', 'Ask AI', ThemeIcon.asClassName(Codicon.sparkle), true, async () => {
				host.chatHost.askAi(buildAskAiPrompt(text, context.fileName, context.page));
			})),
			new Separator(),
			menuStore.add(new Action('reader.makeNote', 'Make note', ThemeIcon.asClassName(Codicon.note), true, async () => {
				await this.makeNote(context, host.ticketFolder, text, host);
			})),
			menuStore.add(new Action('reader.readAloud', 'Read aloud', ThemeIcon.asClassName(Codicon.play), true, async () => {
				// B4: the page comes with the selection, so the audio row and the note it makes say where the
				// passage was read from (a PDF page when the document is a PDF)
				await host.tts.readAloud(text, context.fileName, context.page);
			}))
		];
		// B6 / DEMOW-0128 item 2: a selection in the chat can also append the chat answer to ONE existing note. The
		// item is there for every chat selection, also while the chat has no answer yet (then the selected text is
		// the answer), so the action is always reachable from the chat.
		if (context.place === 'chat') {
			const answer = host.latestChatAnswer?.() || text;
			items.push(new Separator());
			items.push(menuStore.add(new Action('reader.addToNote', 'Add to note', ThemeIcon.asClassName(Codicon.add), true, async () => {
				await this.addToNote(context, host, text, answer);
			})));
		}
		items.push(new Separator());
		items.push(menuStore.add(new Action('reader.makeTicket', 'Make ticket...', ThemeIcon.asClassName(Codicon.newFile), true, async () => {
			await this.makeTicket(context, host.ticketFolder, text, host.makeTicketType?.());
		})));
		this.contextMenuService.showContextMenu({
			getAnchor: () => ({ x, y }),
			getActions: () => items,
			// the menu is over: dispose its actions so none is left behind (DEMOW-0134)
			onHide: () => menuStore.dispose()
		});
	}

	/**
	 * DEMOW-0159 card 8: one of the four actions of a selection WITHOUT a menu - the buttons above a website in the left
	 * column of a card. Every one runs the very action its menu item runs, with the same result: the quote and the
	 * source line into the chat of the card (Ask AI), a Note child ticket (Make note), the passage read aloud (Read
	 * aloud), a ticket of the card's type (Make ticket).
	 */
	runAction(action: ReaderWebsiteAction, context: IReaderSelectionContext, host: IReaderMenuHost): void {
		const text = context.text;
		switch (action) {
			case 'ask':
				host.chatHost.askAi(buildAskAiPrompt(text, context.fileName, context.page));
				break;
			case 'note':
				void this.makeNote(context, host.ticketFolder, text, host);
				break;
			case 'read':
				void host.tts.readAloud(text, context.fileName, context.page);
				break;
			case 'ticket':
				void this.makeTicket(context, host.ticketFolder, text, host.makeTicketType?.());
				break;
		}
	}

	/**
	 * Makes a Note child ticket of the current ticket from the selection (B5). The title input opens with the
	 * suggested title so it can be changed before the note is made; **Esc cancels the whole action** (nothing is
	 * made, the same rule as the ticket type picker); the notes list refreshes right after the note exists.
	 */
	private async makeNote(context: IReaderSelectionContext, ticketFolder: URI, text: string, host: IReaderMenuHost): Promise<void> {
		try {
			const suggested = makeNoteTitle(text);
			// the title can be changed before the note is made (B5)
			const edited = await this.quickInputService.input({
				value: suggested,
				prompt: 'Title of the new note (edit if you like, or press Enter to keep it):',
				title: 'Make note',
				placeHolder: suggested
			});
			// A4 / DEMOW-0122 item 3 and DEMOW-0128 item 4: Esc (the input resolves to undefined) cancels the whole
			// action - no note is made at all, so the notes list stays as it was
			if (edited === undefined) {
				return;
			}
			const title = edited.trim() || suggested;
			await this.createNote(host, title, noteDescription(text, context.fileName, context.page), 'Make a reading note from text selected in the Reader component.', `the Reader document${context.fileName ? ` "${context.fileName}"` : ''}`);
		} catch (err) {
			this.notificationService.error(`Could not make the note. Original error: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	private async createNote(host: Pick<IReaderMenuHost, 'ticketFolder' | 'refreshNotes'>, title: string, description: string, userRequest: string, sourceLabel: string): Promise<void> {
		const types = await this.conversionService.getTicketTypes(undefined).catch(() => []);
		const noteType = types.find(t => t.id.toLowerCase() === 'note') ?? types[0];
		const result = await this.conversionService.createTicketFromText({
			parent: host.ticketFolder,
			ticketType: noteType?.id ?? 'note',
			title,
			description,
			userRequest,
			sourceLabel,
			parentLabel: basename(host.ticketFolder)
		});
		host.refreshNotes?.(); // B5: the notes list shows the new note right away
		this.notifyOpenedTicket(`Note ${result.ticketId} created under this ticket.`, result.folder, result.ticketId);
	}

	/** Card 10: one note of messages picked in the chat, without a question. False: it was not made (and the user was told). */
	async makeChatNote(messages: readonly IPickedChatMessage[], from: { readonly fileName?: string; readonly page?: number }, host: Pick<IReaderMenuHost, 'ticketFolder' | 'refreshNotes'>): Promise<boolean> {
		try {
			await this.createNote(host, chatNoteTitle(messages), chatNoteDescription(messages, from.fileName, from.page), 'Make a note from messages selected in the Reader chat.', 'the Reader chat');
			return true;
		} catch (err) {
			this.notificationService.error(`Could not make the note. Your messages are still selected. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return false;
		}
	}

	/** Card 10: the new title and text of a note, written into its own ticket. */
	async saveNote(note: IReaderNoteEntry, title: string, description: string): Promise<void> {
		const root = await this.workspacesExplorerService.findWorkspaceRootUri(note.uri);
		await this.instantiationService.createInstance(TicketDataEngine).updateTicket({
			workspace_id: root.fsPath,
			ticket_id: relativePath(root, note.uri) || note.id,
			updates: { '/Title': title, '/Description': description },
			worklog_record: {
				user_request: 'Edit a note in the Reader component.',
				update_summary: `Changed the title and text of note ${note.id} in the Reader.`,
				update_details: `- Title: ${title}\n- Description: ${description.length} characters`,
				update_conclusion: 'Note changed by the user.',
				commit: null
			}
		}, { updateBy: 'User' });
	}

	/**
	 * B6: appends a chat answer to ONE existing note. With exactly one note of this ticket the answer goes straight
	 * into it (no extra question: the ticket asks for "add to one note"); with more than one note a quick pick asks
	 * which one; with none a new note is made. The answer goes under a `## Answer from the chat` section of the
	 * chosen note's description, so the note keeps its quote and the user's own notes and gains the answer.
	 * Resolves to the note's ticket id.
	 */
	private async addToNote(context: IReaderSelectionContext, host: IReaderMenuHost, selectedText: string, answer: string): Promise<string | undefined> {
		try {
			const notes = await readNoteChildren(host.ticketFolder, host.fileService);
			// one note: append to it right away; several notes: ask which one; no note: make one
			const target = notes.length === 1
				? { kind: 'existing' as const, note: notes[0] }
				: await this.pickNoteTarget(notes);
			if (!target) {
				return undefined; // the picker was cancelled: nothing is made (A4 the same way)
			}
			if (target.kind === 'existing') {
				await this.appendToNote(host, target.note, selectedText, answer, context);
				return target.note.id;
			}
			return await this.makeNoteFromAnswer(host, selectedText, answer, context);
		} catch (err) {
			this.notificationService.error(`Could not add the answer to a note. Original error: ${(err as Error | undefined)?.message || String(err)}`);
			return undefined;
		}
	}

	/** The quick pick of "Add to note": one entry per existing note, plus "New note" when there is none yet. */
	private async pickNoteTarget(notes: readonly IReaderNoteEntry[]): Promise<
		{ kind: 'existing'; note: IReaderNoteEntry } | { kind: 'new' } | undefined
	> {
		interface INoteItem extends IQuickPickItem { readonly noteId?: string; readonly isNew?: boolean }
		const items: INoteItem[] = notes.map(note => ({
			label: note.title,
			description: note.excerpt || note.id,
			detail: note.id,
			noteId: note.id
		}));
		if (!notes.length) {
			items.push({ label: 'New note', description: 'This ticket has no note yet; a new note is made', isNew: true });
		}
		const picked = await this.quickInputService.pick(items, {
			title: 'Add to note',
			placeHolder: 'Add the chat answer to which note?'
		});
		if (!picked) {
			return undefined;
		}
		const item = picked as INoteItem;
		if (item.isNew) {
			return { kind: 'new' };
		}
		const note = notes.find(n => n.id === item.noteId);
		return note ? { kind: 'existing', note } : undefined;
	}

	/** Appends the answer to one existing note: its body plus the answer section, written back to the note's own ticket file. */
	private async appendToNote(host: IReaderMenuHost, note: IReaderNoteEntry, selectedText: string, answer: string, context: IReaderSelectionContext): Promise<void> {
		const body = await readNoteBodyText(note, host.fileService);
		const description = `${body.trim()}\n\n${answerSection(selectedText, answer, context)}`;
		// the note keeps its title and gains the answer in its Description; the work log says what happened
		await this.writeNoteDescription(host, note, description);
		host.refreshNotes?.(); // B5: the list shows the updated note right away
		this.notifyOpenedTicket(`The chat answer was added to note ${note.id}.`, note.uri);
	}

	/**
	 * Writes a note's Description back to its own ticket file with the file service: the `- **Description**: ...`
	 * line of the first ticket file that has one (README.md first, then ticket.md and the other names of
	 * {@link TICKET_FILE_CANDIDATES}), stored with the project's own {@link replaceTicketReadmeDescription} so the
	 * one-line `<br>` form every ticket reader decodes is kept. When no ticket file has a Description line yet, the
	 * first ticket file gets one added after its heading. A note folder with no ticket file at all gets a README.md
	 * with the real fields.
	 */
	private async writeNoteDescription(host: IReaderMenuHost, note: IReaderNoteEntry, description: string): Promise<void> {
		for (const name of TICKET_FILE_CANDIDATES) {
			for (const base of [URI.joinPath(note.uri, '.agents', name), URI.joinPath(note.uri, name)]) {
				if (!await host.fileService.exists(base)) {
					continue;
				}
				const content = (await host.fileService.readFile(base)).value.toString();
				const replaced = replaceTicketReadmeDescription(content, description);
				// the project's reader writes the one-line `<br>` form; when the file has no Description line the
				// content is unchanged (found=false), so one line is added after the heading instead
				const updated = replaced.found ? replaced.content : addDescriptionLine(content, description);
				await host.fileService.writeFile(base, VSBuffer.fromString(updated));
				return;
			}
		}
		// no ticket file at all: the note is listed from its folder, so write a README.md with the real fields
		const readme = `# ${note.id}\n\n- **Ticket ID**: ${note.id}\n- **Ticket Type**: note\n- **Title**: ${note.title}\n- **Description**: ${encodeTicketDescription(description)}\n`;
		await host.fileService.writeFile(URI.joinPath(note.uri, '.agents', 'README.md'), VSBuffer.fromString(readme));
	}

	/** Makes a new note from the chat answer when the ticket has no note yet (the picker offered "New note"). */
	private async makeNoteFromAnswer(host: IReaderMenuHost, selectedText: string, answer: string, context: IReaderSelectionContext): Promise<string | undefined> {
		const types = await this.conversionService.getTicketTypes(undefined).catch(() => []);
		const noteType = types.find(t => t.id.toLowerCase() === 'note') ?? types[0];
		const description = `${buildAskAiPrompt(selectedText, context.fileName, context.page).replace(/\n+$/, '')}\n\n${answerSection(selectedText, answer, context)}`;
		const result = await this.conversionService.createTicketFromText({
			parent: host.ticketFolder,
			ticketType: noteType?.id ?? 'note',
			title: makeNoteTitle(selectedText),
			description,
			userRequest: 'Add a chat answer to a note from the Reader component.',
			sourceLabel: `the Reader chat${context.fileName ? ` with "${context.fileName}"` : ''}`,
			parentLabel: basename(host.ticketFolder)
		});
		host.refreshNotes?.(); // B5: the new note shows up right away
		this.notificationService.info(`Note ${result.ticketId} created with the chat answer.`);
		return result.ticketId;
	}

	/** Builds a note from a chat answer without a context menu (a driven check can call it); the created note's id. */
	async addAnswerToNote(selectedText: string, answer: string, host: IReaderMenuHost): Promise<string | undefined> {
		return this.addToNote({ place: 'chat', text: selectedText }, host, selectedText, answer);
	}

	/** The note list of one ticket, read with the real ticket readers (a driven check can call it). */
	async listNotes(host: IReaderMenuHost): Promise<IReaderNoteEntry[]> {
		return readNoteChildren(host.ticketFolder, host.fileService);
	}

	/**
	 * Makes a ticket of the card's "Make ticket creates" type from the selection (DEMOW-0159): the type the user picked
	 * in the card's settings is used directly - no type picker opens at the top of the window. When the picked type was
	 * deleted from the workspace, one plain sentence says so and where to pick a new one; no other type is taken.
	 * Without a setting the built-in task type is used (the workspace templates may also be empty; the type is still
	 * built then). The notification carries the Open button as before (B7).
	 */
	private async makeTicket(context: IReaderSelectionContext, ticketFolder: URI, text: string, wantedType?: string): Promise<void> {
		try {
			const typeId = (wantedType ?? '').trim() || BUILT_IN_DEFAULT_TICKET_TYPE;
			const types = await this.conversionService.getTicketTypes(undefined).catch(() => []);
			// the picked type is gone from the workspace: say so and where to pick another one; nothing is substituted
			if (types.length && !types.some(t => (t.id || '').toLowerCase() === typeId.toLowerCase())) {
				this.notificationService.warn(`The ticket type '${typeId}' is not in this workspace anymore. Pick another one in the Reader card's "..." menu, "Component settings...", then select the text and make the ticket again.`);
				return;
			}
			const result = await this.conversionService.createTicketFromText({
				parent: ticketFolder,
				ticketType: typeId,
				title: makeNoteTitle(text),
				description: text,
				userRequest: 'Make a ticket from text selected in the Reader component.',
				sourceLabel: `the Reader document${context.fileName ? ` "${context.fileName}"` : ''}`,
				parentLabel: basename(ticketFolder)
			});
			// B7: the notification carries a button that OPENS the new ticket
			this.notifyOpenedTicket(`Ticket ${result.ticketId} created under this ticket.`, result.folder, result.ticketId);
		} catch (err) {
			this.notificationService.error(`Could not make the ticket. Original error: ${(err as Error | undefined)?.message || String(err)}`);
		}
	}

	/**
	 * A notification with an Open button that OPENS the new ticket (B7 / DEMOW-0128 item 3): the ticket page is opened
	 * in the editor (`EntityDetailEditorInput`, the same input UI-177 uses) and the folder is revealed in the
	 * Workspaces tree, so clicking Open really lands on the new ticket instead of only selecting it in the tree.
	 */
	private notifyOpenedTicket(message: string, folder: URI, ticketId?: string): void {
		this.notificationService.notify({
			severity: Severity.Info,
			message,
			actions: {
				primary: [new Action('reader.openTicket', 'Open', ThemeIcon.asClassName(Codicon.book), true, async () => {
					// the new ticket's own folder and id (what createTicketFromText returned), not the attachments folder
					const name = (ticketId ?? basename(folder)).trim() || basename(folder);
					try {
						await this.editorService.openEditor(new EntityDetailEditorInput(folder, name), { pinned: true });
					} catch (err) {
						// one plain sentence first, then the original error (the UI rules)
						this.notificationService.error(`The new ticket page did not open. Original error: ${(err as Error | undefined)?.message || String(err)}`);
					}
					await revealResourceInPane(this.viewsService, folder);
				})]
			}
		});
	}
}

/**
 * The note description, the answer section and the Description line helper live in `common/readerNotes.ts`
 * (pure text, no services, no DOM), so the note tests can run without the browser layer. This file imports
 * them and passes them on, because the widget and the browser tests use these names from here.
 */
export { addDescriptionLine, answerSection, noteDescription };
export type { IReaderSelectionContext };