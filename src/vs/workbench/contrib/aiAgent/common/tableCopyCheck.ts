/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { stringHash } from '../../../../base/common/hash.js';

/*
 * CI-196 (ANYAG-0856): an AI Prompt card that refers to a table / query result and only asks for its rows as a JSON
 * array (nothing filtered, rewritten or reasoned) gets the rows copied exactly, with no model call (free, never drops
 * rows). Whether the prompt asks only that is judged BY MEANING by one short call (it replaced a regex over the prompt's
 * words), cached by the prompt text. The card says so in a visible note.
 */

export const TABLE_COPY_CHECK = 'tableCopy';

export const TABLE_COPY_SYSTEM_PROMPT = [
	'You check an AI prompt that refers to a table. Judge by meaning, not by words.',
	'copy = true only when the prompt asks for nothing but the referenced rows, unchanged, as a JSON array (all rows, no filtering, sorting, rewriting, summarizing or reasoning; renaming or picking columns is a change).',
	'Reply with JSON only: {"copy": true|false, "reason": "one short sentence"}'
].join('\n');

export interface ITableCopyVerdict {
	readonly copy: boolean;
	readonly reason: string;
}

export function tableCopyKey(prompt: string, table: string): string {
	const text = `${table}\n\u0000${prompt.trim()}`;
	return `${stringHash(text, 0).toString(36)}-${text.length}`;
}

export function tableCopyRequest(prompt: string, table: string, columns: readonly string[]): string {
	const p = prompt.trim();
	return [`=== TABLE ===\n${table}${columns.length ? ` (columns: ${columns.slice(0, 40).join(', ')})` : ''}`, `=== PROMPT ===\n${p.length > 8000 ? `${p.slice(0, 8000)}\n... [cut]` : p}`, 'Does the prompt ask only for the rows unchanged as a JSON array? JSON only.'].join('\n\n');
}

export function parseTableCopyVerdict(text: string): ITableCopyVerdict | string {
	let t = (text || '').trim();
	const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(t);
	if (fence) {
		t = fence[1].trim();
	}
	let v: unknown;
	try {
		v = JSON.parse(t);
	} catch (e) {
		return `the reply is not valid JSON (${e instanceof Error ? e.message : String(e)})`;
	}
	const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
	if (!o || typeof o.copy !== 'boolean') {
		return '"copy" is not true or false';
	}
	return { copy: o.copy, reason: typeof o.reason === 'string' ? o.reason.trim() : '' };
}

/** The note on the card of a prompt answered by copying the rows. */
export function tableCopyNote(table: string, rows: number, model: string, reason: string): string {
	return `Rows copied exactly from ${table} (${rows} row${rows === 1 ? '' : 's'}, no model call): the prompt only asks for the rows as JSON. Checked by ${model}${reason ? `: ${reason}` : '.'}`;
}
