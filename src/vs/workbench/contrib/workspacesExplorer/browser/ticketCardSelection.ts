/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, isHTMLElement } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IAgentFocusSelection, IAgentFocusService } from '../../centeredChat/common/agentFocusContext.js';

/** The first element under `root` (depth first) that matches. */
function findElement(root: HTMLElement, match: (el: HTMLElement) => boolean): HTMLElement | undefined {
	const stack: Element[] = Array.from(root.children).reverse();
	while (stack.length) {
		const el = stack.pop()!;
		if (isHTMLElement(el) && match(el)) {
			return el;
		}
		for (let i = el.children.length - 1; i >= 0; i--) {
			stack.push(el.children[i]);
		}
	}
	return undefined;
}

/** The class of the picked card (with a focus-colour outline). */
export const AGENT_SELECTED_CARD_CLASS = 'agent-selected-card';

/**
 * CI-147: what "selected" means on a ticket page, for Agent Central in the side bar.
 * - A component card is picked by a click anywhere on it (its header, its value, a button) or by keyboard focus inside
 *   it; it gets a focus-colour outline. A click on the page outside every card clears it.
 * - On a Board, the ticket card that has keyboard focus (or was pressed) is picked.
 * The pick is published to {@link IAgentFocusService} for the page's ticket folder.
 */
export class TicketCardSelectionTracker extends Disposable {
	private _cardFieldId: string | undefined;
	private _folder: URI | undefined;
	private _root: HTMLElement | undefined;

	constructor(
		private readonly _folderOf: () => URI | undefined,
		@IAgentFocusService private readonly _focusService: IAgentFocusService
	) {
		super();
		this._register(toDisposable(() => this._publish(undefined)));
	}

	attach(root: HTMLElement): void {
		this._root = root;
		this._register(addDisposableListener(root, 'mousedown', e => this._onPointer(e.target, true), true));
		this._register(addDisposableListener(root, 'focusin', e => this._onPointer(e.target, false)));
	}

	/** The page shows another ticket (or none): the old pick is cleared. */
	syncFolder(): void {
		const folder = this._folderOf();
		if (this._folder && folder?.toString() !== this._folder.toString()) {
			this._publish(undefined);
			this._cardFieldId = undefined;
		}
		this._folder = folder;
	}

	/** After the page was rendered again: the picked card (if it is still there) gets its outline back. */
	reapply(): void {
		this.syncFolder();
		if (!this._root || !this._cardFieldId) {
			return;
		}
		const card = this._findCard(this._cardFieldId);
		if (card) {
			this._mark(card, true);
		} else {
			this._cardFieldId = undefined;
			this._publish(undefined);
		}
	}

	private _onPointer(target: EventTarget | null, isClick: boolean): void {
		this.syncFolder();
		if (!this._folder || !this._root) {
			return;
		}
		for (let el = isHTMLElement(target) ? target : null; el && el !== this._root; el = el.parentElement) {
			if (el.classList.contains('ticket-board-card')) {
				const id = el.getAttribute('data-ticket-id') || '';
				if (id) {
					const titleEl = findElement(el, x => x.classList.contains('title'));
					const title = (titleEl?.textContent || '').trim();
					this._select(undefined);
					this._publish({ kind: 'board', tickets: [{ id, ...(title ? { title } : {}) }] });
				}
				return;
			}
			if (el.classList.contains('section-card')) {
				const fieldId = el.getAttribute('data-field-id') || '';
				if (fieldId) {
					this._select(el);
					return;
				}
			}
		}
		if (isClick) {
			this._select(undefined);
			this._publish(undefined);
		}
	}

	private _select(card: HTMLElement | undefined): void {
		if (this._cardFieldId && this._root) {
			const old = this._findCard(this._cardFieldId);
			if (old && old !== card) {
				this._mark(old, false);
			}
		}
		this._cardFieldId = card?.getAttribute('data-field-id') || undefined;
		if (card && this._cardFieldId) {
			this._mark(card, true);
			const title = (card.getAttribute('data-field-label') || '').trim() || this._cardFieldId;
			const type = (card.getAttribute('data-field-type') || '').trim();
			this._publish({ kind: 'card', card: { fieldId: this._cardFieldId, title, ...(type ? { type } : {}) } });
		}
	}

	private _findCard(fieldId: string): HTMLElement | undefined {
		if (!this._root) {
			return undefined;
		}
		return findElement(this._root, el => el.classList.contains('section-card') && el.getAttribute('data-field-id') === fieldId);
	}

	private _mark(card: HTMLElement, on: boolean): void {
		card.classList.toggle(AGENT_SELECTED_CARD_CLASS, on);
		card.style.outline = on ? '2px solid var(--vscode-focusBorder, #3b82f6)' : '';
		card.style.outlineOffset = on ? '2px' : '';
	}

	private _publish(sel: IAgentFocusSelection | undefined): void {
		if (this._folder) {
			this._focusService.setSelection(this._folder, sel);
		}
	}
}
