/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, EventType } from '../../../../base/browser/dom.js';
import { Action, Separator } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { revealResourceInPane } from '../../workspacesExplorer/browser/workspaceRevealInPane.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { ISelectionTicketService } from './selectionTicket.js';
import { ISelectionTicketPlace, MAKE_TICKET_MENU_LABEL, orderSelectionTicketTypes, SELECTION_TICKET_NO_WORKSPACE, SELECTION_TICKET_TITLE_MAX, selectionTicketDescription, selectionTicketSourceLine, selectionTicketTarget, selectionTicketTitle } from '../common/selectionTicket.js';
import { IQuickNotesConversionService } from './quickNotesConversionService.js';
import { selectedTextIn } from './selectionMarkdown.js';

/** The CSS class of the elements that offer the menu (the harness finds them by it). */
export const SELECTION_TICKET_HOST_CLASS = 'selection-ticket-host';

interface ITypeItem extends IQuickPickItem {
	readonly typeId: string;
}

interface IWorkspaceItem extends IQuickPickItem {
	readonly root: URI;
}

export class SelectionTicketService implements ISelectionTicketService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IQuickNotesConversionService private readonly conversionService: IQuickNotesConversionService,
		@IEditorService private readonly editorService: IEditorService,
		@IViewsService private readonly viewsService: IViewsService
	) { }

	attach(element: HTMLElement, place: () => ISelectionTicketPlace | Promise<ISelectionTicketPlace>): IDisposable {
		element.classList.add(SELECTION_TICKET_HOST_CLASS);
		return addDisposableListener(element, EventType.CONTEXT_MENU, (e: MouseEvent) => {
			if (e.defaultPrevented) {
				return; // an inner element (a nested host) showed its menu
			}
			const selected = selectedTextIn(element);
			e.preventDefault();
			e.stopPropagation();
			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: e.clientX, y: e.clientY }),
				getActions: () => [
					new Action('selectionTicket.copy', 'Copy', ThemeIcon.asClassName(Codicon.copy), !!selected, async () => {
						if (selected) {
							await this.clipboardService.writeText(selected.plain);
						}
					}),
					new Separator(),
					new Action('selectionTicket.make', MAKE_TICKET_MENU_LABEL, ThemeIcon.asClassName(Codicon.issues), !!selected?.markdown.trim(), async () => {
						if (selected) {
							await this.makeTicket(selected.markdown, await place());
						}
					})
				]
			});
		});
	}

	async makeTicket(text: string, place: ISelectionTicketPlace): Promise<URI | undefined> {
		try {
			const workspaces = (await this.workspacesExplorerService.getWorkspaces()).filter(w => !w.isMissing);
			const nameOf = (root: URI) => workspaces.find(w => isEqual(w.uri, root))?.name ?? basename(root);
			const target = selectionTicketTarget(place, workspaces.map(w => w.uri.toString()), workspaces.find(w => w.isCurrent)?.uri.toString());
			let parent: URI;
			let parentLabel: string;
			if (target.kind === 'none') {
				this.notificationService.info(SELECTION_TICKET_NO_WORKSPACE);
				return undefined;
			} else if (target.kind === 'ticket') {
				parent = URI.parse(target.folder);
				parentLabel = place.ticketId || basename(parent);
			} else if (target.kind === 'workspace') {
				parent = URI.parse(target.root);
				parentLabel = `Workspace ${nameOf(parent)}`;
			} else {
				const picked = await this.quickInputService.pick<IWorkspaceItem>(
					target.roots.map(r => URI.parse(r)).map(root => ({ label: nameOf(root), description: root.fsPath, root, iconClass: ThemeIcon.asClassName(Codicon.rootFolder) })),
					{ title: 'Make ticket: workspace', placeHolder: 'Which workspace should the new ticket go in? (at its top level)' });
				if (!picked) {
					return undefined;
				}
				parent = picked.root;
				parentLabel = `Workspace ${picked.label}`;
			}

			const root = await this.workspacesExplorerService.findWorkspaceRootUri(parent);
			const types = orderSelectionTicketTypes(await this.conversionService.getTicketTypes(root));
			if (!types.length) {
				this.notificationService.info(`There is no ticket type to make the ticket with in ${parentLabel}. Add a template first.`);
				return undefined;
			}
			const type = await this.quickInputService.pick<ITypeItem>(
				types.map(t => ({ label: t.name, description: t.id, typeId: t.id, iconClass: ThemeIcon.asClassName(t.icon) })),
				{ title: `Make ticket under ${parentLabel} (step 1 of 2)`, placeHolder: 'Choose the ticket type. The selected text becomes its description.' });
			if (!type) {
				return undefined;
			}
			const title = await this.quickInputService.input({
				title: `Make ticket: ${type.label} under ${parentLabel} (step 2 of 2)`,
				prompt: `The title of the new ticket (at most ${SELECTION_TICKET_TITLE_MAX} characters suggested). Press Enter to create it.`,
				value: selectionTicketTitle(text),
				validateInput: async v => v.trim() ? undefined : 'Write a title.'
			});
			if (title === undefined) {
				return undefined;
			}
			const description = selectionTicketDescription(text, selectionTicketSourceLine(place, new Date()));
			const res = await this.conversionService.createTicketFromText({
				parent, ticketType: type.typeId, title: title.trim(), description,
				userRequest: `Make a ticket from text selected in ${place.label}.`,
				sourceLabel: `text selected in ${place.label}`,
				parentLabel
			});
			const open = async () => {
				await this.editorService.openEditor(new EntityDetailEditorInput(res.folder, res.ticketId), { pinned: true });
				await revealResourceInPane(this.viewsService, res.folder);
			};
			this.notificationService.prompt(Severity.Info,
				`Created ${res.ticketId} "${title.trim()}" under ${parentLabel}.${res.statusWarning ? ` ${res.statusWarning}` : ''}`,
				[{ label: 'Open', run: () => { void open(); } }]);
			return res.folder;
		} catch (err) {
			this.notificationService.error(`Could not make the ticket. Original error: ${err instanceof Error ? err.message : String(err)}`);
			return undefined;
		}
	}
}

