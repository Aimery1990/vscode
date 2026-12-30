/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize2 } from '../../../../nls.js';
import { Action2, ICommandPaletteOptions, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ActiveEditorContext, FocusedViewContext } from '../../../common/contextkeys.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { WorkflowEditor } from '../../workflowsManager/browser/workflowEditor.js';
import { EntityDetailEditor } from './entityDetailEditor.js';
import { TicketPagesEditor } from './ticketPagesEditor.js';
import { embeddedTicketPage, ITicketPageNavigation, onDidChangeEmbeddedTicketPage, TICKET_PAGE_IN_WORKFLOW } from './ticketCardOutline.js';

// UI-262: "Find in Ticket" and "Go to Card", in the title bar of the editor: there also when the page is scrolled down.

const SHOWS_TICKET_PAGE = ContextKeyExpr.or(ActiveEditorContext.isEqualTo(EntityDetailEditor.ID), ContextKeyExpr.and(ActiveEditorContext.isEqualTo(WorkflowEditor.ID), TICKET_PAGE_IN_WORKFLOW))!;

class TicketPageInWorkflowContext extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentTicketPageInWorkflow';

	constructor(@IEditorGroupsService editorGroupsService: IEditorGroupsService) {
		super();
		// (also true where no element has the focus)
		this._register(editorGroupsService.registerContextKeyProvider({
			contextKey: TICKET_PAGE_IN_WORKFLOW, onDidChange: onDidChangeEmbeddedTicketPage,
			getGroupContextKeyValue: group => !!embeddedTicketPage(group)
		}));
	}
}
registerWorkbenchContribution2(TicketPageInWorkflowContext.ID, TicketPageInWorkflowContext, WorkbenchPhase.AfterRestored);

abstract class TicketPageAction extends Action2 {
	constructor(options: Pick<ICommandPaletteOptions, 'id' | 'title' | 'icon' | 'keybinding'>, order: number) {
		super({ ...options, category: localize2('anyAgentCategory', "AnyAgent"), f1: true, precondition: SHOWS_TICKET_PAGE, menu: { id: MenuId.EditorTitle, group: 'navigation', order, when: SHOWS_TICKET_PAGE } });
	}

	/** `context`: the editor group whose title bar was clicked. */
	run(accessor: ServicesAccessor, context?: { readonly groupId?: number }): void {
		const groups = accessor.get(IEditorGroupsService);
		const group = (typeof context?.groupId === 'number' ? groups.getGroup(context.groupId) : undefined) ?? groups.activeGroup;
		const pane = group.activeEditorPane;
		const page = pane instanceof TicketPagesEditor ? pane.activePage : pane instanceof WorkflowEditor ? embeddedTicketPage(group) : undefined;
		if (page) {
			this.act(page);
		}
	}

	protected abstract act(page: ITicketPageNavigation): void;
}

registerAction2(class FindInTicketAction extends TicketPageAction {
	constructor() {
		super({
			id: 'anyagent.ticket.find', title: localize2('findInTicket', "Find in Ticket"), icon: Codicon.search,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib + 1, primary: KeyMod.CtrlCmd | KeyCode.KeyF,
				// (a code editor in a card, and the side bar, have a find of their own)
				when: ContextKeyExpr.and(SHOWS_TICKET_PAGE, EditorContextKeys.focus.toNegated(), FocusedViewContext.isEqualTo(''))
			}
		}, -20);
	}

	protected act(page: ITicketPageNavigation): void {
		page.openFind();
	}
});

registerAction2(class GoToCardAction extends TicketPageAction {
	constructor() {
		super({ id: 'anyagent.ticket.goToCard', title: localize2('goToCard', "Go to Card (List of All Cards)"), icon: Codicon.listTree }, -19);
	}

	protected act(page: ITicketPageNavigation): void {
		page.openCardOutline();
	}
});
