/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ISelectionTicketPlace } from '../common/selectionTicket.js';

export const ISelectionTicketService = createDecorator<ISelectionTicketService>('selectionTicketService');

/**
 * UI-177: text selected in an AI chat (Agent Central, centered and side view) or an AI card output (AI Agent answer and
 * steps, AI Prompt output) becomes a ticket. Every place calls {@link ISelectionTicketService.attach} on the element
 * that shows the text; the right-click menu there has Copy and "Make ticket...".
 */
export interface ISelectionTicketService {
	readonly _serviceBrand: undefined;
	/**
	 * Right-click inside `element`: a menu with Copy and "Make ticket..." for the text selected in it (both disabled
	 * without a selection). `place` says where the text is (asked at the right-click).
	 */
	attach(element: HTMLElement, place: () => ISelectionTicketPlace | Promise<ISelectionTicketPlace>): IDisposable;
	/** Ticket type, title, then the ticket under the place's ticket (or at a workspace root); `undefined` when cancelled. */
	makeTicket(text: string, place: ISelectionTicketPlace): Promise<URI | undefined>;
}
