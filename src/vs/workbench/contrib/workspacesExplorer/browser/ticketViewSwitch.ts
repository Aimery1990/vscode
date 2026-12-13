/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { parseBoardModeKeys, resolveRememberedTicketView, TicketView, ticketViewsOf, updateTicketViewKeys } from '../common/ticketBoardModel.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';

/**
 * UI-116: the view switch of a ticket ("Workflow" / "Details" / "Board" text buttons). It sits at the top right of
 * every view of a ticket: in the action row of the Details page, in the head of the Board, and at the top right of a
 * workflow canvas. Normal tickets show Details and Board only.
 *
 * DOM: `div.ticket-view-switch[role=group]` > `button.ticket-view-switch-btn[data-view=workflow|details|board]`
 * (`.active` + `aria-pressed="true"` on the shown view), each a codicon and its text label.
 */

export const TICKET_VIEW_LABELS: { readonly [view in TicketView]: string } = { workflow: 'Workflow', details: 'Details', board: 'Board' };

const TICKET_VIEW_ICONS: { readonly [view in TicketView]: ThemeIcon } = { workflow: Codicon.typeHierarchySub, details: Codicon.layoutPanelLeft, board: Codicon.project };

const TICKET_VIEW_TITLES: { readonly [view in TicketView]: string } = {
	workflow: 'Show the workflow canvas',
	details: 'Show the ticket details (fields, cards, attributes, work log)',
	board: 'Show the child tickets as a board, by status'
};

/** Workflow and Sub-Workflow tickets have a canvas (the Workflow view). */
export function isWorkflowTicketType(ticketType: string | undefined): boolean {
	return (ticketType || '').trim().toLowerCase() === 'workflow' || isSubWorkflowTicketType(ticketType);
}

/** The switch's styles: each host (ticket page, workflow editor) adds them in a `style` element. */
export const TICKET_VIEW_SWITCH_CSS = `
.ticket-view-switch { display: inline-flex; align-items: center; gap: 2px; flex: none; padding: 2px; border-radius: 7px; box-sizing: border-box;
	background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 6%, var(--vscode-editor-background, #1e1e1e));
	border: 1px solid color-mix(in srgb, var(--vscode-foreground, #cccccc) 16%, var(--vscode-editor-background, #1e1e1e)); }
.ticket-view-switch-btn { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 10px; margin: 0; border: none; border-radius: 5px;
	background: transparent; color: var(--vscode-descriptionForeground, #9ca3af); font-family: var(--vscode-font-family, system-ui, sans-serif);
	font-size: 12px; font-weight: 500; line-height: 1; cursor: pointer; white-space: nowrap; }
.ticket-view-switch .ticket-view-switch-btn .codicon { font-size: 13px; color: inherit !important; }
.ticket-view-switch-btn:hover { color: var(--vscode-foreground, #e5e5e5); background: var(--vscode-toolbar-hoverBackground, rgba(90, 93, 94, 0.31)); }
.ticket-view-switch-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: 1px; }
.ticket-view-switch-btn.active, .ticket-view-switch-btn.active:hover { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); cursor: default; }
`;

export interface ITicketViewSwitchOptions {
	readonly isWorkflowTicket: boolean;
	readonly active: TicketView;
	onPick(view: TicketView): void;
}

/** Fills `host` (a `div.ticket-view-switch`, created when omitted) with the buttons and returns it. */
export function renderTicketViewSwitch(opts: ITicketViewSwitchOptions, host?: HTMLElement): HTMLElement {
	const el = host ?? $('div.ticket-view-switch');
	el.classList.add('ticket-view-switch');
	el.setAttribute('role', 'group');
	el.setAttribute('aria-label', 'Ticket view');
	el.replaceChildren();
	for (const view of ticketViewsOf(opts.isWorkflowTicket)) {
		const active = view === opts.active;
		const btn = append(el, $<HTMLButtonElement>(`button.ticket-view-switch-btn${active ? '.active' : ''}`, {
			type: 'button', 'data-view': view, title: TICKET_VIEW_TITLES[view], 'aria-pressed': active ? 'true' : 'false'
		}));
		append(btn, $(`span${ThemeIcon.asCSSSelector(TICKET_VIEW_ICONS[view])}`));
		append(btn, $('span.ticket-view-switch-label', undefined, TICKET_VIEW_LABELS[view]));
		btn.addEventListener('click', e => {
			e.preventDefault();
			e.stopPropagation();
			if (view !== opts.active) {
				opts.onPick(view);
			}
		});
	}
	return el;
}

// ---------------------------------------------------------------------------------------------------------------
// Remembered view (per ticket, workspace storage, per user)
// ---------------------------------------------------------------------------------------------------------------

/** Tickets last shown as a Board (UI-25; shared with the Board toggle of every ticket). */
export const BOARD_MODE_STORAGE_KEY = 'anyagent.ticketPage.boardModeTickets';
/** Workflow tickets last shown as a page (Details or Board) instead of their canvas (UI-116). */
const WORKFLOW_PAGE_STORAGE_KEY = 'anyagent.ticketPage.workflowPageTickets';

function storageKeys(workspacesExplorerService: IWorkspacesExplorerService): { page: string; board: string } {
	const email = workspacesExplorerService.getActiveUserEmail();
	return email
		? { page: `${WORKFLOW_PAGE_STORAGE_KEY}:${email}`, board: `${BOARD_MODE_STORAGE_KEY}:${email}` }
		: { page: WORKFLOW_PAGE_STORAGE_KEY, board: BOARD_MODE_STORAGE_KEY };
}

/** The last view of a ticket (a workflow ticket's default is its canvas, any other ticket's is Details). */
export function readRememberedTicketView(storageService: IStorageService, workspacesExplorerService: IWorkspacesExplorerService, ticketUri: URI, isWorkflowTicket: boolean): TicketView {
	const keys = storageKeys(workspacesExplorerService);
	return resolveRememberedTicketView(isWorkflowTicket, ticketUri.toString(),
		parseBoardModeKeys(storageService.get(keys.page, StorageScope.WORKSPACE)),
		parseBoardModeKeys(storageService.get(keys.board, StorageScope.WORKSPACE)));
}

/** Remembers the view a ticket was switched to. */
export function rememberTicketView(storageService: IStorageService, workspacesExplorerService: IWorkspacesExplorerService, ticketUri: URI, isWorkflowTicket: boolean, view: TicketView): void {
	const keys = storageKeys(workspacesExplorerService);
	const page = parseBoardModeKeys(storageService.get(keys.page, StorageScope.WORKSPACE));
	const board = parseBoardModeKeys(storageService.get(keys.board, StorageScope.WORKSPACE));
	const next = updateTicketViewKeys(isWorkflowTicket, ticketUri.toString(), view, page, board);
	if (isWorkflowTicket && JSON.stringify(next.pageKeys) !== JSON.stringify(page)) {
		storageService.store(keys.page, JSON.stringify(next.pageKeys), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
	if (JSON.stringify(next.boardKeys) !== JSON.stringify(board)) {
		storageService.store(keys.board, JSON.stringify(next.boardKeys), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}
