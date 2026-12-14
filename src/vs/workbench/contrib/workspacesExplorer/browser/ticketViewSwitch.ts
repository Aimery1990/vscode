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
import { WORKFLOW_ICON } from '../../workflowsManager/common/workflowIcon.js';

/**
 * UI-116 / UI-117: the view switch of a ticket (Workflow / Details / Board). It sits at the top right of every view of a
 * ticket: in the action row of the Details page, in the head of the Board, and at the top right of a workflow canvas.
 * Normal tickets show Details and Board only.
 *
 * UI-117: the buttons are icon-only squares that look like their neighbours (the tooltip carries the words), one style
 * per place (`variant`):
 * - `row`: the Details page's action row, the 28px squares of Refresh (same inline style); the shown view looks like the
 *   pressed Attributes toggle;
 * - `board`: the Board head, the 32px `ticket-board-btn icon` squares; the shown view has `.active`;
 * - `canvas`: the workflow canvas, the Workflow Outline (layers) button's look. Collapsed it is one button (Board, a click
 *   goes straight to the Board); hover or keyboard focus expands it to the left with the other views (Workflow, the shown
 *   one, and Details). On a touch screen without hover the first tap expands it and a tap on a revealed button switches.
 *
 * DOM: `div.ticket-view-switch.ticket-view-switch-{variant}[role=group]` >
 * `button.ticket-view-switch-btn[data-view=workflow|details|board]` (a codicon only; `.active` + `aria-pressed="true"`
 * on the shown view; `title` / `aria-label` "Workflow view", "Details view", "Board view").
 */

export const TICKET_VIEW_LABELS: { readonly [view in TicketView]: string } = { workflow: 'Workflow', details: 'Details', board: 'Board' };

const TICKET_VIEW_ICONS: { readonly [view in TicketView]: ThemeIcon } = { workflow: WORKFLOW_ICON, details: Codicon.layoutPanelLeft, board: Codicon.project };

const TICKET_VIEW_TITLES: { readonly [view in TicketView]: string } = {
	workflow: 'Workflow view: the workflow canvas',
	details: 'Details view: the ticket\'s fields, cards, attributes and work log',
	board: 'Board view: the child tickets by status'
};

/** The tooltip of a view button ("Board view: ...", "(shown now)" on the shown view). */
export function ticketViewTitle(view: TicketView, active: boolean): string {
	return active ? `${TICKET_VIEW_LABELS[view]} view (shown now)` : TICKET_VIEW_TITLES[view];
}

/** Workflow and Sub-Workflow tickets have a canvas (the Workflow view). */
export function isWorkflowTicketType(ticketType: string | undefined): boolean {
	return (ticketType || '').trim().toLowerCase() === 'workflow' || isSubWorkflowTicketType(ticketType);
}

/** The 28px icon-only square of the ticket page's action row (UI-26: Run, Copy, Paste, Refresh, Attributes, Lock). */
export const TICKET_ACTION_ICON_BTN_STYLE = 'display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 28px; padding: 0; border-radius: 6px; cursor: pointer;';
/** A plain action-row button (the Refresh button's tint). */
export const TICKET_ACTION_PLAIN_BTN_STYLE = `${TICKET_ACTION_ICON_BTN_STYLE} background: rgba(255, 255, 255, 0.06); border: 1px solid var(--vscode-widget-border, rgba(255, 255, 255, 0.1)); color: var(--vscode-foreground);`;
/** A pressed action-row toggle (the Attributes toggle while the panel is hidden). */
export const TICKET_ACTION_PRESSED_BTN_STYLE = `${TICKET_ACTION_ICON_BTN_STYLE} background: rgba(56, 189, 248, 0.16); border: 1px solid rgba(56, 189, 248, 0.4); color: #38bdf8;`;

/** The switch's styles: each host (ticket page, board, workflow editor) adds them in a `style` element. */
export const TICKET_VIEW_SWITCH_CSS = `
.ticket-view-switch { display: inline-flex; align-items: center; gap: 8px; flex: none; box-sizing: border-box; }
.ticket-view-switch-btn { margin: 0; }
.ticket-view-switch-btn.active { cursor: default; }
.ticket-view-switch-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: 1px; }
.ticket-view-switch-canvas { gap: 6px; }
.ticket-view-switch-canvas .ticket-view-switch-btn { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 30px; padding: 0;
	font-size: 14px; border-radius: 7px; box-sizing: border-box; background: rgba(10, 28, 22, 0.88); border: 1px solid rgba(52, 211, 153, 0.45); color: #6ee7b7;
	cursor: pointer; backdrop-filter: blur(8px); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
	transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease; }
.ticket-view-switch-canvas .ticket-view-switch-btn .codicon { font-size: 14px; color: inherit; }
.ticket-view-switch-canvas .ticket-view-switch-btn.active { background: rgba(16, 185, 129, 0.24); border-color: #34d399; color: #ffffff; box-shadow: 0 4px 14px rgba(16, 185, 129, 0.25); }
.ticket-view-switch-canvas:not(.expanded):not(:has(.ticket-view-switch-btn:focus-visible)) > .ticket-view-switch-btn:not([data-view="board"]) { display: none; }
@media (hover: hover) {
	.ticket-view-switch-canvas:hover > .ticket-view-switch-btn:not([data-view="board"]) { display: inline-flex !important; }
	.ticket-view-switch-canvas .ticket-view-switch-btn:hover { background: rgba(16, 185, 129, 0.24); border-color: #34d399; color: #ffffff; box-shadow: 0 4px 14px rgba(16, 185, 129, 0.25); }
}
`;

export type TicketViewSwitchVariant = 'row' | 'board' | 'canvas';

export interface ITicketViewSwitchOptions {
	readonly isWorkflowTicket: boolean;
	readonly active: TicketView;
	/** Where the switch sits (its buttons look like their neighbours there); `row` when omitted. */
	readonly variant?: TicketViewSwitchVariant;
	onPick(view: TicketView): void;
}

/** Canvas switches listening for a tap outside them. */
const outsideListening = new WeakSet<HTMLElement>();

/** Fills `host` (a `div.ticket-view-switch`, created when omitted) with the buttons and returns it. */
export function renderTicketViewSwitch(opts: ITicketViewSwitchOptions, host?: HTMLElement): HTMLElement {
	const variant = opts.variant ?? 'row';
	const el = host ?? $('div.ticket-view-switch');
	el.classList.add('ticket-view-switch');
	el.classList.remove('ticket-view-switch-row', 'ticket-view-switch-board', 'ticket-view-switch-canvas', 'expanded');
	el.classList.add(`ticket-view-switch-${variant}`);
	el.setAttribute('role', 'group');
	el.setAttribute('aria-label', 'Ticket view');
	el.replaceChildren();
	let lastPointerType = '';
	for (const view of ticketViewsOf(opts.isWorkflowTicket)) {
		const active = view === opts.active;
		const title = ticketViewTitle(view, active);
		const classes = variant === 'row' ? '.btn-secondary' : variant === 'board' ? '.ticket-board-btn.icon' : '';
		const btn = append(el, $<HTMLButtonElement>(`button.ticket-view-switch-btn${classes}${active ? '.active' : ''}`, {
			type: 'button', 'data-view': view, title, 'aria-label': `${TICKET_VIEW_LABELS[view]} view`, 'aria-pressed': active ? 'true' : 'false'
		}));
		if (variant === 'row') {
			btn.setAttribute('style', active ? TICKET_ACTION_PRESSED_BTN_STYLE : TICKET_ACTION_PLAIN_BTN_STYLE);
		}
		append(btn, $(`span${ThemeIcon.asCSSSelector(TICKET_VIEW_ICONS[view])}`, variant === 'row' ? { style: 'font-size: 14px;' } : undefined));
		btn.addEventListener('click', e => {
			e.preventDefault();
			e.stopPropagation();
			// (a keyboard click, detail 0, comes from a focused button: the switch is already shown expanded)
			if (variant === 'canvas' && !el.classList.contains('expanded') && e.detail !== 0 && !canHover(el, lastPointerType)) {
				// touch: the first tap shows the other views, a tap on one of them switches
				el.classList.add('expanded');
				return;
			}
			if (view !== opts.active) {
				opts.onPick(view);
			}
		});
	}
	if (variant === 'canvas') {
		el.onpointerdown = e => { lastPointerType = e.pointerType; };
		el.onpointerleave = e => {
			if (e.pointerType === 'mouse') {
				el.classList.remove('expanded');
			}
		};
		// a tap anywhere else collapses it again (one listener per switch, gone once the switch left the page)
		const doc = el.ownerDocument;
		if (outsideListening.has(el)) {
			return el;
		}
		outsideListening.add(el);
		let wasConnected = false;
		const outside = (e: PointerEvent) => {
			wasConnected ||= el.isConnected;
			if (wasConnected && !el.isConnected) {
				doc.removeEventListener('pointerdown', outside, true);
				outsideListening.delete(el);
			} else if (!el.contains(e.target as Node)) {
				el.classList.remove('expanded');
			}
		};
		doc.addEventListener('pointerdown', outside, true);
	}
	return el;
}

/** Whether the pointer that clicked can hover (a mouse or pen; a touch, or a screen without hover, can not). */
function canHover(el: HTMLElement, pointerType: string): boolean {
	if (pointerType === 'touch') {
		return false;
	}
	if (pointerType === 'mouse' || pointerType === 'pen') {
		return true;
	}
	const win = el.ownerDocument.defaultView;
	return !win?.matchMedia || win.matchMedia('(hover: hover)').matches;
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
