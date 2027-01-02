/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, append, $, EventType } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { CenteredChatWidget, ICenteredChatOpenContext } from '../../centeredChat/browser/centeredChatWidget.js';
import { IReaderNotesTarget } from '../../centeredChat/browser/readerChatPick.js';
import { IReaderMaterialProvider } from '../../centeredChat/browser/readerMaterialEntry.js';
import { IReaderSelectionContext } from './readerDocumentView.js';
import { READER_MIN_MESSAGES_HEIGHT } from '../common/reader.js';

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
	/**
	 * DEMOW-0159 (items 3 and 4): the key of this card (the ticket folder and its card field). The chat inside the card
	 * keeps ONE conversation of its own under this key: a new one when the card opens, the same one when the card is
	 * drawn anew. Undefined: the chat then behaves like any other docked Agent Central.
	 */
	readonly key?: string;
	/**
	 * DEMOW-0159 (the chat understands the material): builds the material of this card (what the document shows now, the
	 * pages around it, and a tool that searches or reads the whole file) for the chat inside the card. Without it the
	 * chat sends no material and looks and behaves exactly as before.
	 */
	readonly material?: () => IReaderMaterialProvider;
	/** Card 10: the Notes area, where messages picked in the chat become a note. */
	readonly notes?: IReaderNotesTarget;
	/** Card 10: {@link ReaderChatHost.leastHeight} changed (the settings were shown or hidden, an attachment, a longer text). */
	readonly onDidChangeLeastHeight?: () => void;
}

/** The minimal shape of the chat widget's session records "Add to note" reads (the widget keeps them private). */
type ChatSessionShape = {
	sessions?: Array<{ id: string; updatedAt?: number; messages: Array<{ role: string; content: string }> }>;
	currentSessionId?: string;
};

export class ReaderChatHost extends Disposable {

	private readonly widget: CenteredChatWidget;
	private readonly host: HTMLElement;
	private readonly store = new DisposableStore();
	/** DEMOW-0159 (the chat understands the material): builds the material of this card (undefined: none). */
	private readonly materialProvider?: () => IReaderMaterialProvider;

	constructor(parent: HTMLElement, options: IReaderChatHostOptions) {
		super();
		// DEMOW-0135: the host of the docked chat is a flex COLUMN that fills the card's chat box, so the
		// widget inside gets a real height to lay out in: its header and its input area keep their own
		// height and the messages take the room between them (media/reader.css gives the messages at
		// least 80px and a scroll). Without this the widget's floating-window minimum (400px) squeezed
		// the messages into a thin strip.
		this.host = append(parent, $('div.reader-chat-docked'));
		this.host.style.display = 'flex';
		this.host.style.flexDirection = 'column';
		// DEMOW-0128 item 5: the docked chat has to fill its box and give the height to the messages, so the card's
		// chat is readable instead of a thin strip. `flex: 1` + `min-height: 0` let it take the room the right column
		// has. DEMOW-0150: `overflow: visible` lets the model picker's dropdown open upward past the chat box; the
		// messages scroll inside their own box (media/reader.css), so nothing else spills.
		this.host.style.flex = '1';
		this.host.style.minHeight = '0';
		this.host.style.height = '100%';
		this.host.style.overflow = 'visible';
		this.host.style.boxSizing = 'border-box';
		this.widget = this._register(options.instantiationService.createInstance(CenteredChatWidget));
		// DEMOW-0159 (items 3 and 4): the entry point of a Reader card: the chat is docked in the card's box, starts a NEW
		// empty conversation of its own (the earlier ones stay in History) and does not take the focus when the ticket
		// opens, so Cmd+Shift+P still opens the Command Palette. The right-hand panel keeps attachDocked + show.
		this.widget.attachDockedForReader(this.host, { key: options.key, notes: options.notes });
		// DEMOW-0159 (the chat understands the material): this card's chat knows the file the card shows now, so a
		// question about it is answered from its text (the chip above the input names it).
		this.materialProvider = options.material;
		// DEMOW-0159 card 6 (B): the card opens -> the material comes back with it; a later refreshMaterial() only follows
		// the document (another page, another file) and never turns a material the user turned off back on.
		this.refreshMaterial(true);
		if (options.onDidChangeLeastHeight && typeof mainWindow.ResizeObserver === 'function') {
			const observer = new mainWindow.ResizeObserver(options.onDidChangeLeastHeight);
			this.widget.readerFixedParts.forEach(part => observer.observe(part));
			this._register(toDisposable(() => observer.disconnect()));
		}
		this._register(this.store);
		// a right-click on a chat selection opens the Reader menu (Ask AI / Make note / Read aloud / Make ticket...
		// plus Add to note). The chat widget attaches its own UI-177 menu (Copy, Make ticket...) to its messages
		// container and calls preventDefault there (centeredChatWidget.ts), so the Reader menu is registered on the
		// CAPTURE phase of the host: it runs before the chat's own handler and stops the event from reaching it, so
		// the four Reader actions (with the chat answer available for Add to note) are the ones the user sees.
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
		}, true)));
	}

	get domNode(): HTMLElement {
		return this.host;
	}

	/** Card 10: no message of the chat is picked any more. */
	clearPicked(): void {
		this.widget.clearReaderPicked();
	}

	/** Card 10: the least height this chat needs: its header, a few lines of messages and its whole input area. */
	get leastHeight(): number {
		return this.widget.readerFixedParts.reduce((sum, part) => {
			const style = mainWindow.getComputedStyle(part);
			return sum + (part.offsetHeight ? part.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0) : 0);
		}, READER_MIN_MESSAGES_HEIGHT + 2 /* the border of the box */);
	}

	/**
	 * DEMOW-0159 (the chat understands the material): the document of this card changed (another page, another file). The
	 * material chip of the chat follows it, so the chip always names what the user is looking at now.
	 * `reopen` (DEMOW-0159 card 6, B): true only when the card OPENS - then a material the user turned off comes back with
	 * the card. A document move passes false, so pressing the chip's cross and then turning a page does not bring the
	 * material back.
	 */
	refreshMaterial(reopen = false): void {
		if (this.materialProvider) {
			this.widget.setReaderMaterial(this.materialProvider(), { reopen });
		}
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
			const all = w.sessions ?? [];
			// the current session first; when it is not open yet (a chat that has not been shown), the session that
			// was updated last carries the latest answer, so "Add to note" still finds something to add
			const session = all.find(s => s.id === w.currentSessionId)
				?? [...all].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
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