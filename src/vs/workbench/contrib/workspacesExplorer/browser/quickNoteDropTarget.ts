/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/quickNoteDropTarget.css';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IQuickNoteDropTarget, QUICK_NOTE_DRAG_MIME, QUICK_NOTES_DROP_ON_TARGET_COMMAND_ID } from '../../quickNotes/common/quickNotes.js';

/** UI-88: the class of a tree row / workspace card while a Quick Note is dragged over it. */
export const QUICK_NOTE_DROP_TARGET_CLASS = 'anyagent-quick-note-drop-target';

/** Whether the drag carries a Quick Note card (only the type is readable while dragging). */
export function isQuickNoteDrag(e: DragEvent): boolean {
	return !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes(QUICK_NOTE_DRAG_MIME);
}

/**
 * UI-88: makes `element` (a workspace card header or a tree row) accept Quick Note cards: it is highlighted while a
 * note is over it, and a drop hands the note id and `target` to the Quick Notes conversion
 * ({@link QUICK_NOTES_DROP_ON_TARGET_COMMAND_ID}). Other drags are left to the element's own handlers.
 * `highlight` is the element that gets the highlight (default: `element`).
 */
export function attachQuickNoteDropTarget(element: HTMLElement, target: () => IQuickNoteDropTarget, commandService: ICommandService, highlight: HTMLElement = element): void {
	let depth = 0;
	const clear = () => {
		depth = 0;
		highlight.classList.remove(QUICK_NOTE_DROP_TARGET_CLASS);
	};
	element.addEventListener('dragenter', e => {
		if (!isQuickNoteDrag(e)) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		depth++;
		highlight.classList.add(QUICK_NOTE_DROP_TARGET_CLASS);
	});
	element.addEventListener('dragover', e => {
		if (!isQuickNoteDrag(e)) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'copy';
		}
		highlight.classList.add(QUICK_NOTE_DROP_TARGET_CLASS);
	});
	element.addEventListener('dragleave', e => {
		if (!isQuickNoteDrag(e)) {
			return;
		}
		e.stopPropagation();
		depth = Math.max(0, depth - 1);
		if (depth === 0 || !element.contains(e.relatedTarget as Node | null)) {
			clear();
		}
	});
	element.addEventListener('drop', e => {
		if (!isQuickNoteDrag(e)) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		clear();
		const noteId = e.dataTransfer?.getData(QUICK_NOTE_DRAG_MIME);
		if (noteId) {
			void commandService.executeCommand(QUICK_NOTES_DROP_ON_TARGET_COMMAND_ID, noteId, target());
		}
	});
}
