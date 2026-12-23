/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** UI-208: a step number in a text, with its place ("step 12"). */
export interface IStepMention {
	readonly no: number;
	readonly start: number;
	readonly end: number;
}

// allow-any-unicode-next-line
const STEP = /\bsteps?\s+#?(\d{1,6})\b|步骤\s*(\d{1,6})|第\s*(\d{1,6})\s*步/gi;

export function stepMentions(text: string): IStepMention[] {
	return [...text.matchAll(STEP)].map(m => ({ no: Number(m[1] ?? m[2] ?? m[3]), start: m.index, end: m.index + m[0].length }));
}

/** Whether a line of an answer is one AnyAgent added about a step (see `unfixedChangesText`). */
export function isOwnStepLine(line: string): boolean {
	return /^\s*(?:\*\*)?Not (?:fixed|done):(?:\*\*)? step \d/.test(line);
}
