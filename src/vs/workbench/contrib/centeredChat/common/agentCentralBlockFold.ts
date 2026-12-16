/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-162 (ANYAG-0793): the tool blocks of an Agent Central answer (parameters, results, what the AI sent) and the code
 * blocks can be very long. A block of more than CHAT_BLOCK_FOLD_LINES lines shows its first CHAT_BLOCK_FOLD_LINES
 * lines, with a "Show all N lines" / "Show less" button under it. Only the display is folded: Copy copies everything.
 */

/** A block with more lines than this is shown folded to this many lines. */
export const CHAT_BLOCK_FOLD_LINES = 10;

/** The number of lines of a block's text (a final line break does not start another line; empty text has 0 lines). */
export function countBlockLines(text: string): number {
	const t = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
	return t.length === 0 ? 0 : t.split('\n').length;
}

/** Whether a block of `lines` lines is shown folded (only when it has more than `max` lines). */
export function shouldFoldBlock(lines: number, max: number = CHAT_BLOCK_FOLD_LINES): boolean {
	return lines > max;
}

/** The text of the fold button of a block of `lines` lines. */
export function foldButtonLabel(lines: number, expanded: boolean): string {
	return expanded ? 'Show less' : `Show all ${lines.toLocaleString('en-US')} lines`;
}
