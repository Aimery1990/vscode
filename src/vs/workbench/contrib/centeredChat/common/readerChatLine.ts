/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * ANYAG Reader card 10: the one small line under the input of the chat inside a Reader card. It says what goes with the
 * next message and how it is answered (`page 7 · LEARN-0004 · gpu-llm · Deep · LEARN`) while the chips and the four
 * pickers are folded away. Plain data, no DOM.
 */

export interface IReaderLineParts {
	/** The label of the material that goes with the question (`book.pdf, page 7`); undefined: none goes. */
	readonly material?: string;
	/** The ticket of the Current tab chip, and the whole text of that chip; undefined: removed. */
	readonly ticketId?: string;
	readonly tab?: string;
	/** The text of the Selected chip; undefined: none, or removed. */
	readonly selection?: string;
	readonly model?: string;
	readonly thinking: string;
	/** The workspace of the chat; undefined: none. */
	readonly workspace?: string;
	readonly memory?: string;
}

/** The words of the line, in the order they are shown. What is not in use has no word. */
export function readerLineWords(p: IReaderLineParts): string[] {
	const page = p.material?.match(/, (page \d+)$/)?.[1];
	const selection = p.selection && p.ticketId && p.selection.startsWith(`${p.ticketId} \u00b7 `) ? p.selection.slice(p.ticketId.length + 3) : p.selection;
	return [page ?? p.material, p.ticketId, selection, p.model, p.thinking, p.workspace].filter((w): w is string => !!w);
}

export function readerLineText(p: IReaderLineParts): string {
	return readerLineWords(p).join(' \u00b7 ');
}

/** Everything in full, one thing per line (the line itself may be cut). */
export function readerLineTooltip(p: IReaderLineParts): string {
	const rows: [string, string | undefined][] = [
		['Reading', p.material], ['Current tab', p.tab], ['Selected', p.selection], ['Model', p.model],
		['Thinking', p.thinking], ['Workspace', p.workspace ?? 'None'], ['Memory', p.memory]];
	return rows.filter(([, value]) => !!value).map(([name, value]) => `${name}: ${value}`).join('\n');
}
