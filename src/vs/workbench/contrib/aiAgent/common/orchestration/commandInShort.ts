/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** One word of a shell line, with its quotes. Nothing that runs something else: no "$(...)" outside of quotes, no backtick. */
const WORD = String.raw`(?:[^\s'"\\;&|<>()\x60]|\\.|'[^']*'|"(?:[^"\\]|\\[^])*")`;
const GAP = String.raw`(?:\s|\\\n)*`;
/** Where the rest runs: "cd <folder> &&", "cd <folder>;", or on a line of its own. Not "cd a || b": there the rest runs when it failed. */
const GOES_TO = new RegExp(String.raw`^cd[ \t]+(?:--[ \t]+)?${WORD}+[ \t]*(?:&&|;(?!;)|\n)${GAP}(?=[^\s])`);
/** NAME=value before a command. */
const SETTING = new RegExp(String.raw`^[A-Za-z_]\w*=${WORD}*[ \t]+(?=[^\s;&|<>()#])`);

/** UI-252: what a command really runs, for a place with room for one line: without the folder it runs in and the settings before it. The whole command stands where the line opens. */
export function commandInShort(command: string): string {
	let rest = command.trim();
	for (; ;) {
		const m = GOES_TO.exec(rest) ?? SETTING.exec(rest);
		if (!m) {
			return rest;
		}
		rest = rest.slice(m[0].length);
	}
}
