/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { countOf, IPickedChatMessage } from '../common/readerChatPick.js';

/** Where the picked messages go: the Notes area of the Reader card. */
export interface IReaderNotesTarget {
	readonly element: HTMLElement;
	/** Makes one note of the messages (in the order of the chat). False: it was not made, and the user was told why. */
	make(messages: readonly IPickedChatMessage[]): Promise<boolean>;
}

interface IPickable {
	readonly button: HTMLElement;
	readonly message: () => IPickedChatMessage;
}

/** A press that moves less than this (pixels) is a click. */
const DRAG_FROM = 5;

/** Reader card 10: picks messages of the chat in a Reader card and makes a note of them (a drag to Notes, or a button). */
export class ReaderChatPick extends Disposable {
	private readonly pickables = new WeakMap<HTMLElement, IPickable>();
	private picked = new Set<HTMLElement>();
	/** The message picked last: Shift goes from here. */
	private from: HTMLElement | undefined;
	/** Listens as long as something is picked. */
	private readonly watching = this._register(new MutableDisposable<DisposableStore>());
	private readonly bar: HTMLElement;
	private readonly count: HTMLElement;
	private readonly makeButton: HTMLButtonElement;
	private pressed: { x: number; y: number; moved: boolean } | undefined;
	private making = false;
	private readonly drag = this._register(new MutableDisposable<DisposableStore>());
	/** While picked messages are dragged: lets them go. */
	private endDrag: (() => void) | undefined;

	constructor(private readonly messages: HTMLElement, inputArea: HTMLElement, private readonly notes: IReaderNotesTarget) {
		super();
		this.bar = $('.agent-central-reader-pick-bar', { role: 'toolbar', 'aria-label': 'Selected messages' });
		inputArea.prepend(this.bar);
		this.count = append(this.bar, $('span.agent-central-reader-pick-count', { role: 'status' }));
		this.makeButton = append(this.bar, $<HTMLButtonElement>('button.agent-central-reader-pick-make', { type: 'button', title: 'Make one note of the selected messages' }));
		this.makeButton.textContent = 'Make note';
		const cancel = append(this.bar, $('button', { type: 'button', title: 'Select nothing (Esc)' }));
		cancel.textContent = 'Cancel';
		this._register(addDisposableListener(this.makeButton, EventType.CLICK, () => void this.make()));
		this._register(addDisposableListener(cancel, EventType.CLICK, () => this.clear()));
		this._register(addDisposableListener(messages, EventType.MOUSE_DOWN, e => {
			const bubble = this.picked.size ? this.messageAt(e.target) : undefined;
			if (bubble && (e.shiftKey || this.picked.has(bubble)) && !isControl(e.target, bubble)) {
				e.preventDefault(); // (it picks or drags messages, not text)
			}
		}));
		this._register(addDisposableListener(messages, EventType.POINTER_DOWN, e => this.press(e)));
		this._register(addDisposableListener(messages, EventType.CLICK, e => {
			const bubble = this.picked.size ? this.messageAt(e.target) : undefined;
			if (bubble && !this.pressed?.moved && !isControl(e.target, bubble)) {
				this.pick(bubble, e.shiftKey);
			}
		}));
		this._register(toDisposable(() => this.clear()));
		this.refresh();
	}

	/** Puts the select button of a finished message beside its copy button. */
	add(bubble: HTMLElement, copyButton: HTMLElement, message: () => IPickedChatMessage): void {
		const button = $('button.agent-central-reader-pick-btn', { type: 'button', title: 'Select', 'aria-label': 'Select this message', 'aria-pressed': 'false' });
		append(button, $('span' + ThemeIcon.asCSSSelector(Codicon.circleLarge), { 'aria-hidden': 'true' }));
		copyButton.before(button);
		button.onclick = e => {
			e.stopPropagation();
			this.pick(bubble, e.shiftKey);
		};
		this.pickables.set(bubble, { button, message });
	}

	/** The same message was drawn anew. */
	redrawn(before: HTMLElement, now: HTMLElement): void {
		if (this.picked.delete(before) && this.pickables.has(now)) {
			this.picked.add(now);
		}
		this.from = this.from === before ? now : this.from;
		this.refresh();
	}

	clear(): void {
		this.from = undefined;
		if (this.picked.size) {
			const were = this.picked;
			this.picked = new Set();
			were.forEach(bubble => this.mark(bubble, false));
		}
		this.refresh();
	}

	private pick(bubble: HTMLElement, range: boolean): void {
		const all = this.all(), a = this.from ? all.indexOf(this.from) : -1, b = all.indexOf(bubble);
		if (range && a >= 0 && a !== b) {
			all.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(m => this.picked.add(m));
		} else if (!this.picked.delete(bubble)) {
			this.picked.add(bubble);
		}
		this.from = this.picked.has(bubble) ? bubble : [...this.picked].pop();
		this.refresh(all);
	}

	/** The messages that can be picked, in the order of the chat. */
	private all(): HTMLElement[] {
		return Array.from(this.messages.children).filter((el): el is HTMLElement => isHTMLElement(el) && this.pickables.has(el));
	}

	private mark(bubble: HTMLElement, on: boolean): void {
		const button = this.pickables.get(bubble)?.button;
		bubble.classList.toggle('agent-central-reader-picked', on);
		button?.setAttribute('aria-pressed', String(on));
		if (button) {
			button.firstElementChild!.className = ThemeIcon.asClassName(on ? Codicon.check : Codicon.circleLarge);
		}
	}

	private refresh(all = this.all()): void {
		all.forEach(bubble => this.mark(bubble, this.picked.has(bubble)));
		this.count.textContent = countOf(this.picked.size, 'selected', 'selected');
		this.bar.classList.toggle('shown', this.picked.size > 0);
		this.makeButton.disabled = this.making;
		if (!this.picked.size) {
			this.watching.clear();
		} else if (!this.watching.value) {
			this.watch();
		}
	}

	private watch(): void {
		const store = this.watching.value = new DisposableStore(), win = getWindow(this.messages);
		store.add(addDisposableListener(win, EventType.POINTER_DOWN, e => {
			if (e.button === 0 && !this.messageAt(e.target) && !this.bar.contains(e.target as Node) && !isScrollbarOrSash(e)) {
				this.clear();
			}
		}, true));
		store.add(addDisposableListener(win, EventType.KEY_DOWN, e => {
			if (e.key === 'Escape' && this.endDrag) {
				// (this Esc ends the drag only)
				e.preventDefault();
				e.stopImmediatePropagation();
				this.endDrag();
			} else if (e.key === 'Escape') {
				this.clear();
			}
		}, true));
	}

	private messageAt(target: EventTarget | null): HTMLElement | undefined {
		let el = target as HTMLElement | null;
		while (el && el.parentElement !== this.messages) {
			el = el.parentElement;
		}
		return el && this.pickables.has(el) ? el : undefined;
	}

	/** A press on a picked message that moves takes all of them along. */
	private press(e: PointerEvent): void {
		const pressed: { x: number; y: number; moved: boolean } = this.pressed = { x: e.clientX, y: e.clientY, moved: false };
		const bubble = this.messageAt(e.target);
		if (e.button !== 0 || !bubble) {
			return;
		}
		const carries = this.picked.has(bubble) && !this.making && !isControl(e.target, bubble);
		const win = getWindow(this.messages), root = this.messages.closest('.monaco-workbench') ?? win.document.body;
		const store = new DisposableStore();
		this.drag.value = store;
		const over = (ev: PointerEvent) => {
			const r = this.notes.element.getBoundingClientRect();
			return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
		};
		let words: HTMLElement | undefined, hint: HTMLElement | undefined;
		const end = () => this.drag.clear();
		store.add(toDisposable(() => {
			words?.remove();
			hint?.remove();
			this.endDrag = undefined;
			root.classList.remove('agent-central-reader-dragging');
		}));
		store.add(addDisposableListener(win, EventType.POINTER_MOVE, ev => {
			if (!pressed.moved && Math.hypot(ev.clientX - pressed.x, ev.clientY - pressed.y) < DRAG_FROM) {
				return;
			}
			pressed.moved = true;
			if (!carries) {
				return; // (it selects text, as always)
			}
			if (!words) {
				words = append(root as HTMLElement, $('.agent-central-reader-drag-words'));
				this.endDrag = end;
				words.textContent = countOf(this.picked.size, 'message', 'messages');
				root.classList.add('agent-central-reader-dragging');
				this.messages.setPointerCapture(ev.pointerId); // a page or a frame on the way does not take it
			}
			words.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
			if (over(ev) && !hint) {
				hint = append(this.notes.element, $('.reader-notes-drop-hint'));
				hint.textContent = 'Drop to make a note';
			} else if (!over(ev)) {
				hint?.remove();
				hint = undefined;
			}
		}, true));
		store.add(addDisposableListener(win, EventType.POINTER_UP, ev => {
			const drop = !!words && over(ev);
			end();
			if (drop) {
				void this.make();
			}
		}, true));
		store.add(addDisposableListener(win, 'pointercancel', end, true));
	}

	private async make(): Promise<void> {
		const messages = this.all().filter(bubble => this.picked.has(bubble)).map(bubble => this.pickables.get(bubble)!.message());
		if (this.making || !messages.length) {
			return;
		}
		this.making = true;
		this.refresh();
		let made = false;
		try {
			made = await this.notes.make(messages);
		} finally {
			this.making = false;
			if (made) {
				this.clear();
			} else {
				this.refresh();
			}
		}
	}
}

/** Whether a click there already does something of its own (a link, a button, a step that opens). */
function isControl(target: EventTarget | null, bubble: HTMLElement): boolean {
	for (let el = target as HTMLElement | null; el && el !== bubble; el = el.parentElement) {
		if (/^(A|BUTTON|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(el.tagName) || /^(button|link|checkbox)$/.test(el.getAttribute('role') ?? '')) {
			return true;
		}
	}
	return isHTMLElement(target) && getWindow(target).getComputedStyle(target).cursor === 'pointer';
}

function isScrollbarOrSash(e: PointerEvent): boolean {
	const el = e.target;
	if (!isHTMLElement(el)) {
		return false;
	}
	if (el.closest('.monaco-sash, .scrollbar')) {
		return true;
	}
	const r = el.getBoundingClientRect();
	return el.scrollHeight > el.clientHeight && e.clientX > r.left + el.clientLeft + el.clientWidth
		|| el.scrollWidth > el.clientWidth && e.clientY > r.top + el.clientTop + el.clientHeight;
}
