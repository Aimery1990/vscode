/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * AI-37: a text that is still being written, or that broke off, may end inside a block of code. What is put under it is
 * then drawn as code too.
 */

// (one that stands deeper belongs to a list: it ends with the list)
const MARK = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The mark of the block of code that is open after this line (empty: none); `open`: the one that was open before it. */
export function blockAfter(line: string, open: string): string {
	const [, mark, rest] = MARK.exec(line) ?? ['', '', ''];
	if (!mark) {
		return open;
	}
	if (open) {
		return mark.startsWith(open) && !rest.trim() ? '' : open;
	}
	return mark.startsWith('`') && rest.includes('`') ? '' : mark;
}

/** The text with its last block of code closed. One that is not at the beginning of its line stands in a list, and ends with it: a mark under it would open a new one. */
export function withBlockClosed(text: string): string {
	const open = text.split(/\r?\n/).reduce((before, line) => !before && line.startsWith(' ') ? '' : blockAfter(line, before), '');
	return open ? `${text}\n${open}` : text;
}
