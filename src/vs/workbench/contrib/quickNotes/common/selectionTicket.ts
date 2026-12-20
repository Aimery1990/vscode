/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { formatWorklogTime } from '../../workspacesExplorer/common/worklogTime.js';
import { fallbackTitleFromContent } from './quickNotesConversion.js';

/**
 * UI-177: text selected in an AI chat or an AI card output becomes a ticket (right-click > "Make ticket..."). The pure
 * parts: the title from the selection, the description with the line saying where the text came from, the order of
 * the ticket types (Note first) and where the new ticket goes.
 */

/** Where the selected text is shown (given by each place that offers "Make ticket..."). */
export interface ISelectionTicketPlace {
	/** Where the text came from, for the source line, e.g. `Agent Central chat`, `the AI Agent card "Research" on DEMOW-0116`. */
	readonly label: string;
	/** The ticket the text is about (its folder, URI string): the new ticket becomes its child. */
	readonly ticketFolder?: string;
	/** Its id, for messages (`under DEMOW-0116`). */
	readonly ticketId?: string;
	/** The workspace the text is in (its root folder, URI string), used when there is no ticket. */
	readonly workspaceRoot?: string;
}

/** The longest title made from a selection (the user can change it before the ticket is made). */
export const SELECTION_TICKET_TITLE_MAX = 60;

/** The title when the selection has no words (only marks or spaces). */
export const SELECTION_TICKET_DEFAULT_TITLE = 'Note from a selection';

/** The ticket type offered first. */
export const SELECTION_TICKET_FIRST_TYPE = 'note';

/** The context menu item. */
export const MAKE_TICKET_MENU_LABEL = 'Make ticket...';

/** A short title: the first line with words, without Markdown marks, at most {@link SELECTION_TICKET_TITLE_MAX} characters. */
export function selectionTicketTitle(text: string): string {
	const plain = (text || '')
		.replace(/^\s*```.*$/gm, '')
		.replace(/\*\*|__|`/g, '')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
	const title = fallbackTitleFromContent(plain).slice(0, SELECTION_TICKET_TITLE_MAX).trim();
	return /[\p{L}\p{N}]/u.test(title) ? title : SELECTION_TICKET_DEFAULT_TITLE;
}

/** `From Agent Central chat, 2026-12-19 02:53:38` (the time in the work log format, UI-176). */
export function selectionTicketSourceLine(place: Pick<ISelectionTicketPlace, 'label'>, when: Date): string {
	const label = (place.label || '').replace(/\s+/g, ' ').trim() || 'an AI output';
	return `From ${label}, ${formatWorklogTime(when)}`;
}

/** The description: the selected text as it is (Markdown kept; only blank lines at its end removed), then the source line. */
export function selectionTicketDescription(text: string, sourceLine: string): string {
	const body = (text || '').replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');
	return body ? `${body}\n\n${sourceLine}` : sourceLine;
}

/** The ticket types with Note first (the others keep their order). */
export function orderSelectionTicketTypes<T extends { readonly id: string }>(types: readonly T[]): T[] {
	const note = types.filter(t => t.id.toLowerCase() === SELECTION_TICKET_FIRST_TYPE);
	return [...note, ...types.filter(t => t.id.toLowerCase() !== SELECTION_TICKET_FIRST_TYPE)];
}

export type SelectionTicketTarget =
	/** A child of the ticket the text is about. */
	| { readonly kind: 'ticket'; readonly folder: string }
	/** The root of a workspace. */
	| { readonly kind: 'workspace'; readonly root: string }
	/** No ticket and no workspace of its own, several workspaces: the user picks one. */
	| { readonly kind: 'pick'; readonly roots: readonly string[] }
	/** No workspace at all. */
	| { readonly kind: 'none' };

/**
 * Where the new ticket goes: under the ticket the text is about; else at the root of its workspace; else at the root
 * of the current workspace (the one marked current in the Workspaces pane), or of the only one; with several
 * workspaces and none current the user picks one; without any workspace nowhere.
 */
export function selectionTicketTarget(place: ISelectionTicketPlace, workspaceRoots: readonly string[], currentRoot?: string): SelectionTicketTarget {
	if (place.ticketFolder) {
		return { kind: 'ticket', folder: place.ticketFolder };
	}
	if (place.workspaceRoot) {
		return { kind: 'workspace', root: place.workspaceRoot };
	}
	if (currentRoot && workspaceRoots.includes(currentRoot)) {
		return { kind: 'workspace', root: currentRoot };
	}
	if (workspaceRoots.length === 1) {
		return { kind: 'workspace', root: workspaceRoots[0] };
	}
	return workspaceRoots.length ? { kind: 'pick', roots: workspaceRoots } : { kind: 'none' };
}

/** The plain message when there is no workspace to put the ticket in. */
export const SELECTION_TICKET_NO_WORKSPACE = 'There is no workspace to put the ticket in. Add a workspace in the Workspaces pane first.';
