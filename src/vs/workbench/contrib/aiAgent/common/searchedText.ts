/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../../base/common/arrays.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';

/*
 * AI-56: what a model means with the arguments of the file search. (Seen in five long runs: "No matches" for a file given as
 * the folder, for `open|close` without is_regex and for the glob "*.ts" with the files further down, although the text was there.)
 */

/**
 * The glob as it is meant: a name is looked for at any depth ("*.ts" is every folder below), and "*" is every file. That is
 * no glob at all: with one, ripgrep also goes into the folders that git ignores.
 */
export function globMeantBy(glob: string): string | undefined {
	const path = glob.replace(/^\.\//, '');
	return /^(?:\*\*\/)?\*{1,2}(?:\.\*)?$/.test(path) || !path ? undefined : glob.includes('/') ? path : `**/${path}`;
}

/**
 * Globs that a file with this name fits, in its folder. (Others may fit them too: ripgrep and the editor do not agree on how
 * a sign of a glob is written as a sign.) A letter with an accent is stored in one of two ways.
 */
export const globsOfName = (name: string) => distinct([name.normalize('NFC'), name.normalize('NFD')]).map(n => n.replace(/[[\]{}*\\!]/g, '?'));

/** What only a regular expression writes this way: \. \b \( .* and a ^ in front. */
const LIKE_A_PATTERN = /\\[a-zA-Z.()[\]{}*+?^$|/]|\.[*+]|^\^/;

/**
 * The regular expressions a text may have been meant as that is nowhere in the files as it is written, the likeliest first.
 * Empty: it is a text ("a || b", "string | undefined").
 */
export function patternsMeantBy(query: string): string[] {
	// (`open\|close` is how grep writes it)
	const text = query.replace(/\\\|/g, '|');
	const parts = text.split('|').filter(p => p.trim());
	const isChoice = parts.length > 1 && !text.includes('||') && /\S\||\|\S/.test(text);
	if (!isChoice && !LIKE_A_PATTERN.test(query)) {
		return [];
	}
	return distinct([text, ...(isChoice ? [parts.map(escapeRegExpCharacters).join('|')] : [])]).filter(matchesSome);
}

/** Whether it is a regular expression, and one that does not fit every line. */
function matchesSome(pattern: string): boolean {
	try {
		return !new RegExp(pattern).test('');
	} catch {
		return false;
	}
}
