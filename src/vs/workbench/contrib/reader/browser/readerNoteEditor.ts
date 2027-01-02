/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getActiveElement } from '../../../../base/browser/dom.js';

/** What the card that shows the box does for it (the card is drawn anew now and then, the box stays). */
export interface IReaderNoteEditorHost {
	/** Writes the note; throws when that does not work. */
	save(title: string, text: string): Promise<void>;
	/** Asks whether the changed words may go. */
	mayDiscard(): Promise<boolean>;
	/** The box is done: the card shows the note again. */
	close(): void;
}

/** Card 10: the box in a note card that changes the note's title and text in place. */
export class ReaderNoteEditor {
	readonly element = $('.reader-note-editor');
	host: IReaderNoteEditorHost | undefined;

	private readonly title: HTMLInputElement;
	private readonly text: HTMLTextAreaElement;
	private readonly saveButton: HTMLButtonElement;
	private readonly message: HTMLElement;
	private busy = false;
	private focused: HTMLInputElement | HTMLTextAreaElement;

	constructor(private readonly before: { readonly title: string; readonly text: string }) {
		this.title = append(this.element, $<HTMLInputElement>('input.reader-note-editor-title', { type: 'text', 'aria-label': 'Title of the note' }));
		this.text = append(this.element, $<HTMLTextAreaElement>('textarea.reader-note-editor-text', { rows: '8', 'aria-label': 'Text of the note' }));
		this.title.value = before.title;
		this.text.value = before.text;
		this.message = append(this.element, $('.reader-note-editor-message', { role: 'alert' }));
		const buttons = append(this.element, $('.reader-note-editor-buttons'));
		this.saveButton = append(buttons, $<HTMLButtonElement>('button.reader-note-editor-save', { type: 'button' }));
		this.saveButton.textContent = 'Save';
		const cancel = append(buttons, $<HTMLButtonElement>('button.reader-note-editor-cancel', { type: 'button' }));
		cancel.textContent = 'Cancel';
		this.focused = this.text;
		this.title.onfocus = () => { this.focused = this.title; };
		this.text.onfocus = () => { this.focused = this.text; };
		this.title.oninput = () => { this.saveButton.disabled = this.busy || !this.title.value.trim(); };
		this.saveButton.onclick = () => void this.save();
		cancel.onclick = () => void this.cancel();
		this.element.onclick = e => e.stopPropagation(); // (a click on the card folds it)
		this.element.onkeydown = e => {
			if (e.key === 'Escape' && !e.isComposing) {
				e.preventDefault();
				e.stopPropagation();
				void this.cancel();
			}
		};
	}

	get hasFocus(): boolean {
		return this.element.contains(getActiveElement());
	}

	/** The text box takes the room that is left, so that Save and Cancel are in sight too. */
	fitInto(height: number): void {
		this.text.style.height = `${Math.min(320, Math.max(60, this.text.offsetHeight + height - this.element.offsetHeight - 20))}px`;
	}

	focus(): void {
		this.focused.focus({ preventScroll: true });
	}

	private async save(): Promise<void> {
		if (this.busy || !this.host) {
			return;
		}
		this.busy = this.saveButton.disabled = true;
		this.message.textContent = '';
		try {
			await this.host.save(this.title.value.trim(), this.text.value.trim());
			this.host.close();
		} catch (err) {
			this.message.textContent = `The note was not saved. Your words are still here. Original error: ${(err as Error | undefined)?.message || String(err)}`;
		} finally {
			this.busy = this.saveButton.disabled = false;
		}
	}

	private async cancel(): Promise<void> {
		if (this.busy || !this.host) {
			return;
		}
		const changed = this.title.value !== this.before.title || this.text.value !== this.before.text;
		this.busy = true;
		const go = !changed || await this.host.mayDiscard();
		this.busy = false;
		if (go) {
			this.host.close();
		} else {
			this.focus();
		}
	}
}
