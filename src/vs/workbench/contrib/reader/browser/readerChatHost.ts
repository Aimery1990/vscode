/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, append, $, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { CenteredChatWidget, ICenteredChatOpenContext } from '../../centeredChat/browser/centeredChatWidget.js';
import { IReaderSelectionContext } from './readerDocumentView.js';

/**
 * UI-178 Reader: the right column's lower half — Agent Central embedded in the card, exactly like the
 * side view (`createInstance(CenteredChatWidget)` + `attachDocked(host)` + `show()`). "Ask AI" fills
 * the chat input with the selected text as a quote; the chat messages keep the shared UI-177
 * "Make ticket..." right-click (attached by SelectionTicketService on its own elements) plus the
 * Reader's own menu for Make note / Read aloud.
 */

export interface IReaderChatHostOptions {
	readonly ticketFolder: URI;
	readonly instantiationService: IInstantiationService;
	readonly onContextMenu?: (context: IReaderSelectionContext, x: number, y: number) => void;
}

/** The minimal shape of the chat widget's session records "Add to note" reads (the widget keeps them private). */
type ChatSessionShape = {
	sessions?: Array<{ id: string; messages: Array<{ role: string; content: string }> }>;
	currentSessionId?: string;
};

export class ReaderChatHost extends Disposable {

	private readonly widget: CenteredChatWidget;
	private readonly host: HTMLElement;
	private readonly store = new DisposableStore();

	constructor(parent: HTMLElement, options: IReaderChatHostOptions) {
		super();
		this.host = append(parent, $('div.reader-chat-docked'));
		this.host.style.display = 'flex';
		this.host.style.flexDirection = 'column';
		this.host.style.height = '100%';
		this.widget = this._register(options.instantiationService.createInstance(CenteredChatWidget));
		this.widget.attachDocked(this.host);
		this.widget.show();
		this._register(this.store);
		// a right-click on a chat selection opens the Reader menu (Make note / Read aloud); the chat's own
		// UI-177 "Make ticket..." menu still shows next to it
		const onContextMenu = options.onContextMenu;
		this._register(this.store.add(addDisposableListener(this.host, EventType.CONTEXT_MENU, e => {
			if (!onContextMenu) {
				return;
			}
			const selection = selectionTextIn(this.host);
			if (!selection) {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			onContextMenu({ place: 'chat', text: selection }, (e as MouseEvent).clientX, (e as MouseEvent).clientY);
		})));
	}

	get domNode(): HTMLElement {
		return this.host;
	}

	/** "Ask AI": puts the quote (with its source) into the chat input; the user writes the question. */
	askAi(prompt: string): void {
		this.widget.restoreFocusTab();
		this.widget.show({ prompt } satisfies ICenteredChatOpenContext);
	}

	/** B6: the text of the latest chat answer, for "Add to note"; the chat keeps its own history. */
	latestAnswer(): string | undefined {
		try {
			// read the current chat session's messages straight off the widget: the last assistant message
			// is the latest answer. The widget keeps its sessions in private members, so the shape goes
			// through `unknown` (a plain cross type would collapse to never). The old getLatestResponse()
			// did not exist on the widget, so "Add to note" never got an answer (ticket DEMOW-0122).
			const w = this.widget as unknown as ChatSessionShape;
			const session = w.sessions?.find(s => s.id === w.currentSessionId);
			const messages = session?.messages ?? [];
			for (let i = messages.length - 1; i >= 0; i--) {
				const m = messages[i];
				if (m && m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
					return m.content.trim();
				}
			}
			return undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * A selection in the chat itself: the Reader menu (Make note / Read aloud) shows on top of the
	 * chat; "Make ticket..." is the shared UI-177 menu that SelectionTicketService already attaches
	 * to the chat elements, so the two menus appear together for a chat selection.
	 */
	showSelectionContext(context: IReaderSelectionContext): void {
		// the Reader menu is registered by the contribution; the widget asks the document-level
		// context menu service through the ReaderContribution (see readerContextMenu.ts)
		const event = new CustomEvent('anyagent-reader-context-menu', {
			detail: context,
			bubbles: true,
			composed: true
		});
		this.host.dispatchEvent(event);
	}

	override dispose(): void {
		this.widget.hide();
		super.dispose();
	}
}

/** The selected text inside `root` (window.getSelection), trimmed; empty when nothing is selected. */
function selectionTextIn(root: HTMLElement): string {
	try {
		const selection = mainWindow.getSelection();
		if (!selection || selection.isCollapsed) {
			return '';
		}
		const text = selection.toString();
		if (!text || !text.trim()) {
			return '';
		}
		const anchor = selection.anchorNode;
		if (anchor && !root.contains(anchor.nodeType === 1 ? anchor : anchor.parentElement)) {
			return '';
		}
		return text.trim();
	} catch {
		return '';
	}
}