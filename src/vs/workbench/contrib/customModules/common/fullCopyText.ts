/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-153: "display may be shortened, copy always gets the full text". A box may show only the start of a long value;
 * every copy button copies the complete value it stands for, never the text shown in the box. Use:
 *   shortenForDisplay(full)   the text to show and whether it was shortened (show FULL_COPY_HINT then)
 *   copyableText(value)       the text a copy button copies: strings as they are, other values as pretty JSON
 *   pickFullText(...values)   the first value that is complete (skips values that end in an old "[truncated]" note)
 */

/** The hint shown under a box whose text was shortened. Plain English, no emoji. */
export const FULL_COPY_HINT = 'Shown shortened. Copy gets the full text.';

/** Characters a box shows before it is shortened (long enough for a normal answer, small enough to stay fast). */
export const DISPLAY_MAX_CHARS = 20000;

/** The marker that ends a shortened display text. */
export const DISPLAY_SHORTENED_MARKER = '\n…';

export interface IDisplayText {
	/** The text to show. */
	readonly text: string;
	/** True when `text` is only the start of the full value. */
	readonly shortened: boolean;
	/** Characters of the full value. */
	readonly fullLength: number;
}

/** The text to show for `full`: the whole text, or its first `maxChars` characters plus "…" when it is longer. */
export function shortenForDisplay(full: string, maxChars = DISPLAY_MAX_CHARS): IDisplayText {
	const text = full ?? '';
	if (text.length <= maxChars) {
		return { text, shortened: false, fullLength: text.length };
	}
	let cut = Math.max(0, maxChars);
	// do not split a surrogate pair
	const code = text.charCodeAt(cut - 1);
	if (cut > 0 && code >= 0xD800 && code <= 0xDBFF) {
		cut--;
	}
	return { text: text.slice(0, cut) + DISPLAY_SHORTENED_MARKER, shortened: true, fullLength: text.length };
}

/** The text a copy button copies for `value`: strings as they are, undefined / null as '', other values as pretty JSON. */
export function copyableText(value: unknown): string {
	if (value === undefined || value === null) {
		return '';
	}
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'object') {
		try {
			return JSON.stringify(value, null, 2) ?? '';
		} catch {
			return String(value);
		}
	}
	return String(value);
}

/**
 * True for a text that was cut when it was stored by an older version ("... [truncated]", "… [truncated: N bytes ...]",
 * "... (truncated)" at the end). Such a text is not the full value.
 */
export function isStoredTruncated(text: string | undefined): boolean {
	if (!text) {
		return false;
	}
	return /(?:\.\.\.|…)\s*[[(]truncated[^\])]*[\])]\s*$/i.test(text);
}

/**
 * The first non-empty value of `values` as copy text, preferring a complete one: a text cut by an older version
 * (isStoredTruncated) is used only when no complete value is available.
 */
export function pickFullText(...values: unknown[]): string {
	let fallback = '';
	for (const value of values) {
		const text = copyableText(value);
		if (!text) {
			continue;
		}
		if (!isStoredTruncated(text)) {
			return text;
		}
		if (!fallback) {
			fallback = text;
		}
	}
	return fallback;
}
