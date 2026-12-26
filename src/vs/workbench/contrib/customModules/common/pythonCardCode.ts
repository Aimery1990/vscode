/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** Strings and comments; a string that is not closed on its line is none (f-strings may go on in newer versions of Python). */
const NOT_CODE = /("""|''')(?:\\[^]|(?!\1)[^\\])*\1|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'|#[^\n]*/g;
const CLOSES: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/**
 * AI-16: why the script of a Python card cannot start, with the line and what to write instead; undefined: nothing found.
 * Only two mistakes are looked for, the ones AIs really make: `return` outside a function, as if the script were the body
 * of one, and brackets that do not fit. In doubt nothing is said: Python itself tells the rest when the card runs.
 */
export function pythonCodeProblem(code: string): string | undefined {
	// (what stands after a string of several lines goes on in the line the string began in)
	const text = code.replace(/\r\n?/g, '\n').replace(NOT_CODE, s => s[0] === '#' ? '' : 's' + s.replace(/[^\n]/g, '').replace(/\n/g, '\\\n'));
	if (/["']/.test(text)) {
		return undefined;
	}
	const open: { readonly bracket: string; readonly line: number }[] = [];
	const blocks: { readonly indent: number; readonly isFunction: boolean }[] = [];
	let goesOn = false;
	for (const [i, row] of text.split('\n').entries()) {
		const line = i + 1;
		if (!open.length && !goesOn && row.trim()) {
			const indent = /^\s*/.exec(row)![0].replace(/\t/g, '        ').length;
			while (blocks.length && blocks[blocks.length - 1].indent >= indent) {
				blocks.pop();
			}
			const isFunction = /^\s*(?:async\s+)?def\b/.test(row);
			if (!isFunction && !blocks.some(b => b.isFunction) && /(?:^|[:;])\s*return\b/.test(row)) {
				return `line ${line} has "return" outside a function, and Python does not start such a script. The script is no function body: it gives its result with OUTPUT. Write "OUTPUT = <value>" instead of "return <value>"`;
			}
			blocks.push({ indent, isFunction });
		}
		for (const c of row) {
			if (c === '(' || c === '[' || c === '{') {
				open.push({ bracket: c, line });
			} else if (CLOSES[c]) {
				const last = open.pop();
				if (last?.bracket !== CLOSES[c]) {
					return `line ${line} has a "${c}" ${last ? `where the "${last.bracket}" of line ${last.line} is still open` : 'that nothing opens'}, and Python does not start such a script`;
				}
			}
		}
		goesOn = row.endsWith('\\');
	}
	return open.length ? `the "${open[0].bracket}" of line ${open[0].line} is never closed, and Python does not start such a script` : undefined;
}
