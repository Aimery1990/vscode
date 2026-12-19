/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { basename, dirname, isEqual, isEqualOrParent, joinPath, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { isReservedFreestyleTemplate } from '../../customModules/common/freestyleTicket.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { clashesWithBuiltInTicketType } from '../../customModules/common/templateNameClash.js';
import { ICustomModule, resolveCustomModuleIcon } from '../../entityPersistence/common/entityPersistence.js';
import { TicketDataEngine } from '../../workspacesExplorer/browser/tools/ticketDataEngine.js';
import { revealResourceInPane } from '../../workspacesExplorer/browser/workspaceRevealInPane.js';
import { buildTicketStatusInfo } from '../../workspacesExplorer/common/templateStatuses.js';
import { readTicketReadmeDescription } from '../../workspacesExplorer/common/ticketDescription.js';
import { findTemplateForType, IStatusOption } from '../../workspacesExplorer/common/ticketStatusPicker.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { modelForDefaultModelTask } from '../../aiAgent/browser/agentModelRouting.js';
import { ModelTaskKind } from '../../aiAgent/common/modelRouting.js';
import { IQuickNoteConversion, IQuickNoteDropTarget, IQuickNoteItem, IQuickNoteLink, IQuickNotesService } from '../common/quickNotes.js';
import { buildNoteFileContent, cleanGeneratedTitle, cleanPolishedText, defaultNoteConversion, describeConversion, fallbackTitleFromContent, fileBaseNameFromTitle, pickDefaultTicketStatus, POLISH_SYSTEM_PROMPT, shouldAskToRemember, TITLE_SYSTEM_PROMPT, uniqueFileName } from '../common/quickNotesConversion.js';
import { IQuickNoteConvertLocation, IQuickNoteTicketType, IQuickNoteTitleSuggestion, showConvertDialog, showDefaultConversionDialog, showPolishDialog } from './quickNotesDialogs.js';

export const IQuickNotesConversionService = createDecorator<IQuickNotesConversionService>('quickNotesConversionService');

/**
 * UI-88: polishing a note with the Default Model, and turning notes into tickets / files of the Workspaces tree (and
 * tickets back into notes).
 */
export interface IQuickNotesConversionService {
	readonly _serviceBrand: undefined;
	/** The ticket types a note can become (the templates; Freestyle, AI Agent and Sub-Workflow excluded). */
	getTicketTypes(workspaceUri?: URI): Promise<readonly IQuickNoteTicketType[]>;
	/** The statuses of a ticket type: its template's in the workspace of `parentUri`, else the global template's. */
	getStatusOptions(ticketType: string, parentUri?: URI): Promise<readonly IStatusOption[]>;
	/** Polishes the note with the Default Model and shows the result: Replace or Keep Original. */
	polishNote(noteId: string): Promise<void>;
	/**
	 * Converts the note: with a type chosen on the card (or a remembered default) and a drop target, a title preview;
	 * otherwise the conversion dialog (type, status, location, title). Then creates the ticket / file, links the note,
	 * offers to remember the conversion and reveals the new item in the Workspaces tree.
	 */
	/** `preset` (UI-90 "Convert to File..."): the type the dialog starts with, instead of the note's or the default one. */
	convertNote(noteId: string, target?: IQuickNoteDropTarget, preset?: IQuickNoteConversion): Promise<void>;
	editDefaultConversion(): Promise<void>;
	/** A ticket dropped on Quick Notes: a note from its title and description (the ticket is not changed). */
	createNoteFromTicket(ticketUri: URI): Promise<IQuickNoteItem | undefined>;
	/** Shows the ticket (Workspaces tree) or opens the file a note is linked to. */
	openLink(link: IQuickNoteLink): Promise<void>;
	/**
	 * UI-177: the one way a ticket is made from a text (a note, a selection in an AI chat or card output): a ticket of
	 * `ticketType` under `parent` (a ticket folder or a workspace root) with the title and the description as given.
	 * It is the user's action: its work log entry says "Update By: User".
	 */
	createTicketFromText(options: ITextTicketOptions): Promise<ITextTicketResult>;
}

/** UI-177: what {@link IQuickNotesConversionService.createTicketFromText} creates. */
export interface ITextTicketOptions {
	/** A ticket folder (the new ticket becomes its child) or a workspace root. */
	readonly parent: URI;
	readonly ticketType: string;
	readonly title: string;
	/** Kept as it is (Markdown included). */
	readonly description: string;
	/** The template default when not given. */
	readonly status?: string;
	/** For the work log: what the user did, e.g. "Make a ticket from text selected in Agent Central chat." */
	readonly userRequest: string;
	/** For the work log: where the text came from, e.g. "a Quick Note". */
	readonly sourceLabel: string;
	/** For the work log: the parent's name, e.g. "DEMOW-0116" or "Workspace Demo". */
	readonly parentLabel: string;
}

export interface ITextTicketResult {
	readonly ticketId: string;
	readonly folder: URI;
	readonly status: string;
	readonly statusWarning?: string;
}

/** Ticket types a note is never converted into (they need more than a title and description). */
const EXCLUDED_TICKET_TYPES = new Set(['agent', 'workspace']);

export class QuickNotesConversionService implements IQuickNotesConversionService {
	declare readonly _serviceBrand: undefined;

	private engine: TicketDataEngine | undefined;

	constructor(
		@IQuickNotesService private readonly quickNotesService: IQuickNotesService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
		@IAgentCredentialService private readonly credentialService: IAgentCredentialService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileService private readonly fileService: IFileService,
		@INotificationService private readonly notificationService: INotificationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IViewsService private readonly viewsService: IViewsService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IEditorService private readonly editorService: IEditorService,
		@IStorageService private readonly storageService: IStorageService
	) { }

	private get ticketEngine(): TicketDataEngine {
		this.engine ??= this.instantiationService.createInstance(TicketDataEngine);
		return this.engine;
	}

	private get dialogHost(): HTMLElement {
		return this.layoutService.activeContainer;
	}

	// ----- types and statuses -----

	async getTicketTypes(workspaceUri?: URI): Promise<readonly IQuickNoteTicketType[]> {
		let modules: ICustomModule[];
		try {
			modules = await this.customModulesService.getCustomModules(workspaceUri);
		} catch {
			modules = [];
		}
		return modules
			.filter(m => !m.isDeprecated && !isReservedFreestyleTemplate(m) && !clashesWithBuiltInTicketType(m) && !isSubWorkflowTicketType(m.id) && !EXCLUDED_TICKET_TYPES.has(m.id.toLowerCase()))
			.map(m => ({ id: m.id, name: m.name || m.id, icon: resolveCustomModuleIcon(m.icon, m.id), color: m.color }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async getStatusOptions(ticketType: string, parentUri?: URI): Promise<readonly IStatusOption[]> {
		if (parentUri) {
			try {
				return (await this.workspacesExplorerService.getStatusInfoForTicket(parentUri, ticketType)).options;
			} catch {
				// fall back to the global template
			}
		}
		let modules: ICustomModule[];
		try {
			modules = await this.customModulesService.getCustomModules(undefined);
		} catch {
			modules = [];
		}
		return buildTicketStatusInfo(findTemplateForType(modules, ticketType)?.statuses).options;
	}

	// ----- the Default Model -----

	/** The model a task uses (CI-193: the Fast model of the Default Model's key when the model is chosen automatically). */
	private async modelLabel(kind: ModelTaskKind): Promise<string | undefined> {
		const model = this.credentialService.getDefaultModel();
		return model ? (await modelForDefaultModelTask(kind, this.credentialService, this.storageService, model)).model : undefined;
	}

	/** The same call path as the AI Prompt component: the credential service with the user's Default Model. */
	private async runModel(systemPrompt: string, prompt: string, kind: ModelTaskKind): Promise<{ text?: string; error?: string }> {
		const model = this.credentialService.getDefaultModel();
		if (!model) {
			return { error: 'No Default Model is set. Choose one in Settings > AI LLM Providers.' };
		}
		try {
			// CI-193: titles and polishing are light work: the Fast model of the Default Model's key when the model is chosen automatically
			const modelId = (await modelForDefaultModelTask(kind, this.credentialService, this.storageService, model)).model;
			const res = await this.credentialService.executePrompt(modelId, prompt, systemPrompt, model.providerId, model.credentialId);
			if (!res.success || !res.text?.trim()) {
				return { error: res.error || 'The model returned no text.' };
			}
			return { text: res.text };
		} catch (err) {
			return { error: err instanceof Error ? err.message : String(err) };
		}
	}

	async polishNote(noteId: string): Promise<void> {
		const note = this.quickNotesService.getNotes().find(n => n.id === noteId);
		if (!note) {
			return;
		}
		if (!note.content.trim()) {
			this.notificationService.info('The note is empty: there is nothing to polish.');
			return;
		}
		const modelLabel = await this.modelLabel('quicknote.polish');
		if (!modelLabel) {
			this.notificationService.warn('Polish uses your Default Model, and none is set. Choose one in Settings > AI LLM Providers.');
			return;
		}
		const original = note.content;
		const polished = await showPolishDialog({
			host: this.dialogHost,
			original,
			modelLabel,
			polish: async () => {
				const res = await this.runModel(POLISH_SYSTEM_PROMPT, original, 'quicknote.polish');
				return res.text ? { text: cleanPolishedText(res.text) } : { error: `Polish failed: ${res.error}` };
			}
		});
		if (polished !== undefined) {
			this.quickNotesService.updateNote(noteId, polished, true);
		}
	}

	private async suggestTitle(content: string): Promise<IQuickNoteTitleSuggestion> {
		const fallback = fallbackTitleFromContent(content) || 'Quick Note';
		const res = await this.runModel(TITLE_SYSTEM_PROMPT, content, 'quicknote.title');
		const title = res.text ? cleanGeneratedTitle(res.text) : '';
		if (title) {
			return { title };
		}
		return { title: fallback, message: `${res.error || 'The model returned no title.'} Using the note's first line instead.` };
	}

	// ----- locations -----

	private async workspaceRootOf(uri: URI): Promise<URI> {
		return this.workspacesExplorerService.findWorkspaceRootUri(uri);
	}

	private async isTicketFolder(folder: URI): Promise<boolean> {
		return this.fileService.exists(joinPath(folder, '.agents', 'ticket.md'));
	}

	private async labelOf(folder: URI, root: URI): Promise<string> {
		if (isEqual(folder, root)) {
			const ws = (await this.workspacesExplorerService.getWorkspaces()).find(w => isEqual(w.uri, root));
			return `Workspace ${ws?.name ?? basename(root)}`;
		}
		return basename(folder);
	}

	/** Where a drop target puts a ticket (a ticket, or the nearest ticket above a plain folder / file) and a file. */
	private async locationFromTarget(target: IQuickNoteDropTarget): Promise<IQuickNoteConvertLocation> {
		const uri = URI.parse(target.uri);
		const root = await this.workspaceRootOf(uri);
		const fileFolder = target.kind === 'file' ? dirname(uri) : uri;
		let ticketParent = uri;
		let ticketNote: string | undefined;
		if (target.kind === 'folder' || target.kind === 'file') {
			ticketParent = root;
			for (let dir = fileFolder; isEqualOrParent(dir, root) && !isEqual(dir, root); dir = dirname(dir)) {
				if (await this.isTicketFolder(dir)) {
					ticketParent = dir;
					break;
				}
			}
			const parentLabel = await this.labelOf(ticketParent, root);
			ticketNote = `"${target.label}" is a plain ${target.kind}: tickets live in ticket folders, so the ticket is created under ${parentLabel} (its nearest ticket). A file is created ${target.kind === 'file' ? 'next to it' : 'in it'}.`;
		}
		const ticketParentLabel = await this.labelOf(ticketParent, root);
		const rootLabel = await this.labelOf(root, root);
		const fileFolderLabel = isEqual(fileFolder, root) ? `${rootLabel} (root folder)` : relativePath(root, fileFolder) || basename(fileFolder);
		return { id: `target:${target.uri}`, label: `${target.kind === 'workspace' ? '' : `${target.label} - `}${rootLabel} (drop target)`, ticketParent, ticketParentLabel, fileFolder, fileFolderLabel, ticketNote };
	}

	private async otherLocations(): Promise<IQuickNoteConvertLocation[]> {
		const locations: IQuickNoteConvertLocation[] = [];
		const workspaces = (await this.workspacesExplorerService.getWorkspaces()).filter(w => !w.isMissing);
		for (const ws of workspaces) {
			locations.push({ id: `ws:${ws.uri.toString()}`, label: `Workspace ${ws.name}`, ticketParent: ws.uri, ticketParentLabel: `Workspace ${ws.name}`, fileFolder: ws.uri, fileFolderLabel: `Workspace ${ws.name} (root folder)` });
		}
		try {
			const index = await this.workspacesExplorerService.getTicketSearchIndex();
			for (const entry of index.entries.filter(e => !e.removedInPath).slice(0, 300)) {
				const label = `${entry.ticketId}${entry.title ? ` · ${entry.title}` : ''}`;
				locations.push({ id: `ticket:${entry.resource.toString()}`, label: `${label} (${entry.workspaceName})`, ticketParent: entry.resource, ticketParentLabel: entry.ticketId, fileFolder: entry.resource, fileFolderLabel: `${entry.ticketId} folder` });
			}
		} catch {
			// the workspace roots are enough
		}
		return locations;
	}

	// ----- convert -----

	async convertNote(noteId: string, target?: IQuickNoteDropTarget, presetOverride?: IQuickNoteConversion): Promise<void> {
		const note = this.quickNotesService.getNotes().find(n => n.id === noteId);
		if (!note) {
			return;
		}
		if (!note.content.trim() && !note.title?.trim()) {
			this.notificationService.info('The note is empty: write something before converting it.');
			return;
		}
		try {
			const dropLocation = target ? await this.locationFromTarget(target) : undefined;
			const others = await this.otherLocations();
			const locations = dropLocation ? [dropLocation, ...others.filter(l => !isEqual(l.ticketParent, dropLocation.ticketParent) || !isEqual(l.fileFolder, dropLocation.fileFolder))] : others;
			if (!locations.length) {
				this.notificationService.warn('There is no workspace to create the ticket in. Add a workspace to the Workspaces pane first.');
				return;
			}
			const types = await this.getTicketTypes(dropLocation ? await this.workspaceRootOf(dropLocation.ticketParent) : undefined);
			// UI-90: the note's own type, else the remembered default, else Task · To Do (not the note's status)
			const own = presetOverride ?? note.conversion;
			const ownValid = own && (own.kind === 'file' || types.some(t => t.id.toLowerCase() === own.ticketType.toLowerCase())) ? own : undefined;
			const presetValid = ownValid ?? defaultNoteConversion(this.quickNotesService.getDefaultConversion(), types);
			const content = note.content;
			const result = await showConvertDialog({
				host: this.dialogHost,
				mode: presetValid && dropLocation ? 'preview' : 'full',
				types,
				initial: presetValid,
				locations,
				getStatusOptions: (type, loc) => this.getStatusOptions(type, loc.ticketParent),
				initialTitle: note.title,
				modelLabel: await this.modelLabel('quicknote.title'),
				generateTitle: () => this.suggestTitle(content || note.title || '')
			});
			if (!result) {
				return;
			}
			const link = result.conversion.kind === 'ticket'
				? await this.createTicket(note, result.conversion.ticketType, result.conversion.status, result.title, result.location)
				: await this.createFile(note, result.conversion.format, result.title, result.location);
			if (!link) {
				return;
			}
			this.quickNotesService.setNoteLink(note.id, link);
			if (!note.conversion || note.conversion.kind !== result.conversion.kind || describeConversion(note.conversion) !== describeConversion(result.conversion)) {
				this.quickNotesService.setNoteConversion(note.id, result.conversion);
			}
			await revealResourceInPane(this.viewsService, URI.parse(link.uri));
			await this.askToRemember(result.conversion, types);
		} catch (err) {
			this.notificationService.error(`Could not convert the note: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private async createTicket(note: IQuickNoteItem, ticketType: string, status: string | undefined, title: string, location: IQuickNoteConvertLocation): Promise<IQuickNoteLink | undefined> {
		const res = await this.createTicketFromText({
			parent: location.ticketParent,
			ticketType,
			title,
			description: note.content.trim(),
			status,
			userRequest: 'Convert a Quick Note into a ticket (dropped on the Workspaces tree).',
			sourceLabel: 'a Quick Note',
			parentLabel: location.ticketParentLabel
		});
		this.notificationService.info(`Created ${res.ticketId} '${title}' (${res.status}) in ${location.ticketParentLabel}.${res.statusWarning ? ` ${res.statusWarning}` : ''}`);
		return { kind: 'ticket', uri: res.folder.toString(), label: res.ticketId };
	}

	async createTicketFromText(options: ITextTicketOptions): Promise<ITextTicketResult> {
		const root = await this.workspaceRootOf(options.parent);
		const rel = isEqual(root, options.parent) ? '' : relativePath(root, options.parent) ?? '';
		const { ticketType, title, description, status } = options;
		const res = await this.ticketEngine.createTicket({
			workspace_id: root.fsPath,
			parent_ticket: rel || '/',
			ticket_type: ticketType,
			title,
			description,
			status,
			worklog_record: {
				user_request: options.userRequest,
				update_summary: `Created ${ticketType} '${title}' from ${options.sourceLabel}.`,
				update_details: `- Title: ${title}\n- Status: ${status ?? '(template default)'}\n- Parent: ${options.parentLabel}\n- Description: the text of ${options.sourceLabel} (${description.length} characters)`,
				update_conclusion: `Ticket created from ${options.sourceLabel}.`,
				commit: null
			}
		}, { updateBy: 'User' }); // UI-177: the user made it (Quick Note conversion, Make ticket...)
		return { ticketId: res.ticket_id, folder: URI.file(res.folder_path), status: res.status, statusWarning: res.status_warning || undefined };
	}

	private async createFile(note: IQuickNoteItem, format: 'md' | 'txt', title: string, location: IQuickNoteConvertLocation): Promise<IQuickNoteLink | undefined> {
		const folder = location.fileFolder;
		const existing = new Set<string>();
		try {
			const stat = await this.fileService.resolve(folder);
			for (const child of stat.children ?? []) {
				existing.add(child.name.toLowerCase());
			}
		} catch {
			// a missing folder is created by writeFile
		}
		const name = await uniqueFileName(fileBaseNameFromTitle(title), format, async n => existing.has(n.toLowerCase()) || await this.fileService.exists(joinPath(folder, n)));
		const fileUri = joinPath(folder, name);
		await this.fileService.createFile(fileUri, VSBuffer.fromString(buildNoteFileContent(title, note.content, format)), { overwrite: false });
		this.workspacesExplorerService.refreshCaches(folder);
		this.notificationService.status(`Created ${name} in ${location.fileFolderLabel}.`, { hideAfter: 3000 });
		return { kind: 'file', uri: fileUri.toString(), label: name };
	}

	/** UI-90: the built-in default with its status resolved (Task · first Todo status), for comparisons. */
	private async resolvedDefault(types: readonly IQuickNoteTicketType[]): Promise<IQuickNoteConversion | undefined> {
		const conversion = defaultNoteConversion(this.quickNotesService.getDefaultConversion(), types);
		if (conversion?.kind !== 'ticket' || conversion.status) {
			return conversion;
		}
		return { ...conversion, status: pickDefaultTicketStatus(await this.getStatusOptions(conversion.ticketType)) };
	}

	private async askToRemember(used: IQuickNoteConversion, types: readonly IQuickNoteTicketType[]): Promise<void> {
		// UI-90: nothing to remember when the used conversion is already the default (remembered or built-in)
		if (!shouldAskToRemember(used, await this.resolvedDefault(types), this.quickNotesService.getRememberPromptSuppressed())) {
			return;
		}
		const typeName = used.kind === 'ticket' ? types.find(t => t.id.toLowerCase() === used.ticketType.toLowerCase())?.name : undefined;
		this.notificationService.prompt(Severity.Info, `Remember this type and status for next time? (${describeConversion(used, typeName)})`, [
			{ label: 'Remember', run: () => this.quickNotesService.setDefaultConversion(used) },
			{ label: 'Don\'t Ask Again', run: () => this.quickNotesService.setRememberPromptSuppressed(true) }
		]);
	}

	async editDefaultConversion(): Promise<void> {
		const types = await this.getTicketTypes();
		const result = await showDefaultConversionDialog({
			host: this.dialogHost,
			types,
			current: this.quickNotesService.getDefaultConversion(),
			getStatusOptions: type => this.getStatusOptions(type)
		});
		if (!result) {
			return;
		}
		this.quickNotesService.setDefaultConversion(result.conversion);
		if (result.conversion) {
			// asking again after a conversion is useful again once the user set a default on purpose
			this.quickNotesService.setRememberPromptSuppressed(false);
		}
		this.notificationService.status(result.conversion ? `Default conversion: ${describeConversion(result.conversion, result.conversion.kind === 'ticket' ? types.find(t => result.conversion?.kind === 'ticket' && t.id.toLowerCase() === result.conversion.ticketType.toLowerCase())?.name : undefined)}.` : 'Default conversion cleared: notes are converted to Task · To Do unless you choose a type.', { hideAfter: 3000 });
	}

	// ----- ticket -> note -----

	async createNoteFromTicket(ticketUri: URI): Promise<IQuickNoteItem | undefined> {
		const existing = this.quickNotesService.getNotes().find(n => n.link?.kind === 'ticket' && isEqual(URI.parse(n.link.uri), ticketUri));
		const ticketId = basename(ticketUri);
		if (existing) {
			this.notificationService.info(`${ticketId} already has a note in Quick Notes (it is linked to the ticket).`);
			return existing;
		}
		let title = '';
		let description = '';
		for (const file of ['README.md', 'ticket.md']) {
			try {
				const text = (await this.fileService.readFile(joinPath(ticketUri, '.agents', file))).value.toString();
				title ||= (text.match(/^- \*\*Title\*\*:[ \t]*(.*)$/m)?.[1] ?? '').trim();
				const desc = readTicketReadmeDescription(text);
				if (!description && desc && desc !== 'None') {
					description = desc;
				}
			} catch {
				// a ticket without that file
			}
		}
		if (!title && !description) {
			this.notificationService.warn(`${ticketId} has no title or description to make a note from.`);
			return undefined;
		}
		const note = this.quickNotesService.createNote(description, { title: title || ticketId, link: { kind: 'ticket', uri: ticketUri.toString(), label: ticketId } });
		this.notificationService.prompt(Severity.Info, `Created a note from ${ticketId}${title ? ` '${title}'` : ''}. The ticket was not changed.`, [
			{ label: 'Move Back (Mark Ticket Removed)...', run: () => void this.moveTicketBack(ticketUri, ticketId) }
		]);
		return note;
	}

	/** "Move back": the ticket is marked Removed (its template's Removed status) after a confirmation; never deleted. */
	private async moveTicketBack(ticketUri: URI, ticketId: string): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			type: 'question',
			message: `Mark ${ticketId} as Removed?`,
			detail: 'The note now holds its title and description. The ticket folder is kept (Removed tickets can be restored from the Workspaces tree).',
			primaryButton: 'Mark Removed'
		});
		if (!confirmed) {
			return;
		}
		try {
			const removed = (await this.workspacesExplorerService.getStatusInfoForTicket(ticketUri)).removedStatus;
			await this.workspacesExplorerService.setEntityStatus(ticketUri, removed, 'User');
			this.workspacesExplorerService.refreshCaches(dirname(ticketUri));
			this.notificationService.status(`${ticketId} was marked ${removed}.`, { hideAfter: 3000 });
		} catch (err) {
			this.notificationService.error(`Could not mark ${ticketId} as Removed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async openLink(link: IQuickNoteLink): Promise<void> {
		const uri = URI.parse(link.uri);
		if (!await this.fileService.exists(uri)) {
			this.notificationService.warn(`${link.label} no longer exists.`);
			return;
		}
		const revealed = await revealResourceInPane(this.viewsService, uri);
		if (link.kind === 'file') {
			await this.editorService.openEditor({ resource: uri, options: { pinned: true } });
		} else if (!revealed) {
			this.notificationService.info(`${link.label} is not shown in the Workspaces tree (its workspace is not listed or a filter hides it).`);
		}
	}
}

export const QUICK_NOTES_POLISH_ICON = Codicon.sparkle;
export const QUICK_NOTES_CONVERT_ICON = Codicon.arrowSwap;
