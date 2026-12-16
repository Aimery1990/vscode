/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-175 (ANYAG-0777): the tool blocks of an Agent Central answer show long texts shortened (the parameters, what the
 * AI sent when its tool request was not valid JSON), so the answer stays under the markdown renderer's limit. The
 * user's rule: display may be shortened, every copy button copies the complete original. Each shortened text is kept
 * with the answer as { shown, full }: the block's Copy button and the answer's Copy button put the full text back.
 */

/** A text shown shortened in an answer, and its complete original. */
export interface IChatFullText {
	readonly shown: string;
	readonly full: string;
}

/** The beginning of a long text and a note of what is not shown (`text` itself when it fits). */
export function cutHeadForChat(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}\n... (${text.length - max} more characters not shown here; Copy copies all of it)` : text;
}

/** The beginning and the end of a long text, with a note of what is not shown in between (`text` itself when it fits). */
export function cutMiddleForChat(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const half = Math.floor(max / 2);
	return `${text.slice(0, half)}\n... (${text.length - 2 * half} characters not shown here; Copy copies all of it) ...\n${text.slice(-half)}`;
}

/** Shortens `text` with `cut` and records it in `into` when it was shortened; returns what is shown. */
export function shownText(text: string, cut: (t: string) => string, into: IChatFullText[] | undefined): string {
	const shown = cut(text);
	if (shown !== text && into) {
		into.push({ shown, full: text });
	}
	return shown;
}

const norm = (s: string) => s.replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ').trim();

/** The complete original of a code block's text, when the block shows a shortened text of the answer. */
export function fullTextOf(blockText: string, pieces: readonly IChatFullText[] | undefined): string | undefined {
	const b = norm(blockText);
	return pieces?.find(p => norm(p.shown) === b)?.full;
}

/** The answer text with every shortened text put back in full (in a quoted block, each line keeps its "> "). */
export function expandFullTexts(content: string, pieces: readonly IChatFullText[] | undefined): string {
	let out = content;
	let from = 0;
	for (const p of pieces ?? []) {
		const quote = (s: string) => s.split('\n').join('\n> ');
		for (const [shown, full] of [[quote(p.shown), quote(p.full)], [p.shown, p.full]]) {
			const at = out.indexOf(shown, from);
			if (at >= 0) {
				out = out.slice(0, at) + full + out.slice(at + shown.length);
				from = at + full.length;
				break;
			}
		}
	}
	return out;
}
